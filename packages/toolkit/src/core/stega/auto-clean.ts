import { ATTR_ENCODED } from '../constants';
import { vercelStegaSplit } from '@vercel/stega';

import { createScopedLogger } from '../utils';
import { decodeStega, type StegaDecodedData } from './clean';
import {
  isIgnoredTextNode,
  resolveEditTarget,
  tagEncodedElement,
  walkTextNodes,
} from './dom';

const debug = createScopedLogger('stega:auto-clean');

interface CleanedInfo {
  original: string;
  cleaned: string;
  /**
   * Kept so a node hidden at clean time can still be tagged once shown. Null
   * when the run does not decode on its own (see `cleanTextNode`).
   */
  decoded: StegaDecodedData | null;
}

export interface StegaAutoClean {
  /** Scan+clean the document and observe for future mutations. Idempotent. */
  start(): void;
  stop(): void;
}

export interface StegaAutoCleanOptions {
  /**
   * Strip stega characters from visible text. Default `true`.
   *
   * `false` leaves the encoded text in the DOM. Only turn this off when the
   * site strips the characters itself (for example by calling `stegaClean` on
   * every field as it renders) — otherwise the invisible payload stays visible
   * to visitors, breaks text measurement and `String.length`, and is read out
   * by screen readers.
   *
   * Click-to-edit tagging is unaffected: elements are still tagged from the
   * payload, so the overlay keeps working either way.
   */
  enabled?: boolean;
}

/**
 * Shared by every cleaner instance and kept across `stop()`. Stripping
 * rewrites the DOM, so once one instance has cleaned a node the payload exists
 * nowhere else: a cleaner that is stopped and started again (React StrictMode
 * remounts the preview in development) must still be able to tag a node that
 * was hidden the first time round. Weakly held, so removed nodes are released.
 */
const cleanedNodes = new WeakMap<Text, CleanedInfo>();

/**
 * Strips stega characters out of visible text at runtime, tagging the closest
 * `[data-prepr-edit-target]` ancestor (or the parent) so the overlay can find
 * it. A debounced MutationObserver re-cleans nodes that frameworks re-render
 * back to their encoded form.
 */
export function createStegaAutoClean(
  options?: StegaAutoCleanOptions,
): StegaAutoClean {
  const stripText = options?.enabled ?? true;
  let observer: MutationObserver | null = null;
  // Nodes stripped while their element had no layout box. Held strongly (a
  // WeakSet could not be iterated) and dropped as soon as tagging succeeds.
  let pendingHidden = new Set<Text>();
  // Nodes seen by the observer but not yet flushed. Accumulated across
  // debounce restarts so a superseded batch is deferred, never dropped.
  let pendingDirty = new Set<Text>();
  let debounceTimeout: ReturnType<typeof setTimeout> | null = null;
  let retryFrame: number | null = null;

  function cleanTextNode(textNode: Text): boolean {
    if (isIgnoredTextNode(textNode)) return false;

    const textContent = textNode.textContent!;
    const info = cleanedNodes.get(textNode);
    // With stripping disabled the text keeps its payload, so the "already
    // handled" marker is the original rather than the stripped form.
    const settled = stripText ? info?.cleaned : info?.original;
    if (info && textContent === settled) {
      // Already handled, so there is nothing left to strip. If the
      // element had no layout box back then (a collapsed dropdown, a closed
      // accordion) it never got tagged, and revealing it fires no mutation the
      // observer can see — so retry the tagging from the remembered payload.
      if (!info.decoded) return false;
      const shown = resolveEditTarget(textNode);
      if (!shown) {
        // Still hidden. Park it again: a fresh instance's first scan lands
        // here for every node an earlier instance stripped.
        pendingHidden.add(textNode);
        return false;
      }
      pendingHidden.delete(textNode);
      if (shown.hasAttribute(ATTR_ENCODED)) return false;
      return tagEncodedElement(shown, info.decoded);
    }

    try {
      const { cleaned: stripped, encoded } = vercelStegaSplit(textContent);
      if (!encoded || stripped === textContent) return false;

      // A run that does not decode is still stripped. Prepr rich-text (HTML)
      // fields can spread one payload across several text nodes (one per
      // list item or paragraph), so no single node decodes — yet each one
      // still carries invisible characters that shift letter-spaced text and
      // are read out by screen readers. Only the tagging needs the payload.
      const decoded = decodeStega(textContent);
      if (!decoded?.href && !stripText) return false;

      cleanedNodes.set(textNode, {
        original: textContent,
        cleaned: stripped,
        decoded: decoded?.href ? decoded : null,
      });
      if (stripText) textNode.textContent = stripped;
      if (!decoded?.href) return false;

      const target = resolveEditTarget(textNode);

      if (target) {
        pendingHidden.delete(textNode);
        return tagEncodedElement(target, decoded);
      }
      // No box yet; `decoded` is retained above so a later pass can tag it.
      pendingHidden.add(textNode);
    } catch (error) {
      debug.log('error cleaning text node', error as object);
    }
    return false;
  }

  /**
   * <title> lives in <head>, outside the observed body — encoded titles show
   * raw garbage in the browser tab. Nothing to tag; just strip. Client-side
   * navigation sets a new title alongside new body content, so every flush
   * of body changes checks it again.
   */
  function cleanTitle(): void {
    // Runs from a timer too, which can fire after the document is gone (a
    // test environment torn down, a page being unloaded).
    if (!stripText || typeof document === 'undefined') return;
    const title = vercelStegaSplit(document.title);
    if (title.encoded) document.title = title.cleaned;
  }

  function scanAndClean(): void {
    walkTextNodes(document.body, cleanTextNode);
    cleanTitle();
  }

  function collectAffected(mutations: MutationRecord[]): Set<Text> {
    const affected = new Set<Text>();
    mutations.forEach((mutation) => {
      if (mutation.type === 'childList') {
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType === Node.TEXT_NODE) {
            affected.add(node as Text);
          } else if (node.nodeType === Node.ELEMENT_NODE) {
            walkTextNodes(node, (textNode) => affected.add(textNode));
          }
        });
      }
      if (
        mutation.type === 'characterData' &&
        mutation.target.nodeType === Node.TEXT_NODE
      ) {
        const textNode = mutation.target as Text;
        const info = cleanedNodes.get(textNode);
        const text = textNode.textContent ?? '';
        // Anything other than this pass's own write is a framework write:
        // either the encoded original put back by a re-render, or new encoded
        // content in a reused node (React writes `nodeValue` when only the
        // string changes). Both need cleaning. The encoded check keeps
        // animated plain text (counters, tickers) from churning the debounce.
        const settled = stripText ? info?.cleaned : info?.original;
        if (text !== settled && vercelStegaSplit(text).encoded) {
          affected.add(textNode);
        }
      }
    });
    return affected;
  }

  /**
   * Re-attempt the nodes parked as hidden. Showing a dropdown mutates a class
   * or inline style rather than the text, so these need a pass of their own.
   */
  function retryPendingHidden(): void {
    if (pendingHidden.size === 0) return;
    // Copy first: cleanTextNode deletes from the set as nodes resolve.
    [...pendingHidden].forEach((textNode) => {
      if (!textNode.isConnected) {
        pendingHidden.delete(textNode);
        return;
      }
      cleanTextNode(textNode);
    });
  }

  function retryPendingHiddenNextFrame(): void {
    retryFrame = null;
    retryPendingHidden();
  }

  // The pass's own writes come back through the observer too, but only as
  // text equal to the remembered cleaned form (filtered in
  // `collectAffected`) or as attributes outside the observed filter, so they
  // never schedule more work.
  function handleMutations(mutations: MutationRecord[]): void {
    const affected = collectAffected(mutations);
    if (affected.size === 0) {
      // Class and style changes arrive on every animation tick, and each
      // retry reads layout for every parked node: one retry per frame is
      // enough to catch a reveal before it is painted.
      if (pendingHidden.size > 0 && retryFrame === null) {
        retryFrame = requestAnimationFrame(retryPendingHiddenNextFrame);
      }
      return;
    }

    // Accumulate across batches. Each debounce restart cancels the previous
    // flush, so a batch that only lived in a local set would be dropped
    // outright — on a streaming or hydrating page, where mutations land
    // faster than the debounce interval, that left most nodes encoded.
    affected.forEach((textNode) => pendingDirty.add(textNode));

    if (debounceTimeout) clearTimeout(debounceTimeout);
    debounceTimeout = setTimeout(() => {
      debounceTimeout = null;
      const batch = [...pendingDirty];
      pendingDirty.clear();
      batch.forEach((textNode) => {
        if (textNode.isConnected) cleanTextNode(textNode);
      });
      cleanTitle();
      retryPendingHidden();
    }, 50);
  }

  // A media query can reveal content (a desktop-only nav once the editor
  // frame is widened) without touching the DOM, so the observer never sees it.
  let resizeTimeout: ReturnType<typeof setTimeout> | null = null;
  function handleResize(): void {
    if (pendingHidden.size === 0 || resizeTimeout) return;
    resizeTimeout = setTimeout(() => {
      resizeTimeout = null;
      retryPendingHidden();
    }, 100);
  }

  function setupObserver(): void {
    window.addEventListener('resize', handleResize, { passive: true });
    observer = new MutationObserver(handleMutations);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      // A dropdown opening only toggles a class or inline style; without these
      // the nodes it reveals are never revisited and stay untagged.
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-expanded'],
    });
  }

  function start(): void {
    if (observer || typeof window === 'undefined') return;

    // Synchronous on purpose: the first scan must win the race against both
    // the click-to-edit tagging pass (which tags without stripping) and the
    // reload a preview-mode transition triggers — a deferred
    // requestIdleCallback scan was killed by that reload, leaving elements
    // tagged but still encoded.
    scanAndClean();
    setupObserver();
    debug.log('stega auto-clean started');
  }

  function stop(): void {
    if (debounceTimeout) {
      clearTimeout(debounceTimeout);
      debounceTimeout = null;
    }
    if (resizeTimeout) {
      clearTimeout(resizeTimeout);
      resizeTimeout = null;
    }
    if (retryFrame !== null) {
      cancelAnimationFrame(retryFrame);
      retryFrame = null;
    }
    if (observer) {
      observer.disconnect();
      observer = null;
      window.removeEventListener('resize', handleResize);
    }
    pendingHidden = new Set();
    pendingDirty = new Set();
    debug.log('stega auto-clean stopped');
  }

  return { start, stop };
}
