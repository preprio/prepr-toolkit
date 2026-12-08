import {
  EVENT_ALLOW_NAVIGATION,
  EVENT_GET_SCROLL_POSITION,
  EVENT_INIT,
  EVENT_ITEM_CHANGED,
  EVENT_REFERENCES,
  EVENT_SCROLL_TO_FIELD,
} from './constants';
import { isLocale, type Locale } from './i18n';
import type { ToolbarStore } from './store';
import {
  createScopedLogger,
  sendPreprEvent,
  setTrustedParentOrigin,
} from './utils';

const debug = createScopedLogger('iframe-bridge');

// Message shapes the Prepr editor posts into the preview iframe.
interface EditorMessage {
  event?: string;
  scrollPosition?: number;
  editMode?: boolean;
  field?: unknown;
  id?: unknown;
  block?: unknown;
  entryId?: unknown;
  fieldById?: unknown;
  asset?: unknown;
  itemId?: unknown;
  referencedIds?: unknown;
  componentIds?: unknown;
  uiLocale?: unknown;
  navigationGuard?: unknown;
  href?: unknown;
  assets?: unknown;
}

/** Which field the editor asked the preview to bring on screen. */
export interface ScrollToFieldMessage {
  field: string;
  id?: string;
  /** Item within a list field value: the n-th `<li>` of a rich text list. */
  block?: number;
  /** The entry's `data-prepr-entry-id`, preferred over `field` when present. */
  entryId?: string;
  /**
   * The same field with stack entries named by id instead of position, as
   * on entries added before save, whose position changes until then.
   */
  fieldById?: string;
  /**
   * URL of the asset the editor focused within the field, for a field that
   * holds several (a gallery).
   */
  asset?: string;
}

/** A content item the open item links to, and the field that links it. */
export interface EditorReference {
  id: string;
  field: string;
}

/**
 * An image asset used by the open item: where its field is, and the part of
 * its CDN URL that identifies it whatever size the page renders it at.
 */
export interface EditorAsset {
  key: string;
  /** Field path in the editor, as stega text carries it. */
  field: string;
  /** The Dynamic Content entry that holds the asset. */
  entryId?: string;
}

/** What the editor told the preview when the handshake completed. */
export interface EditorHandshake {
  /**
   * The content item open in the editor. Absent when the editor does not
   * send one, in which case every tagged element counts as part of it.
   */
  itemId?: string;
  /**
   * Items the open item references. Absent when the editor does not send
   * them, in which case other items are not split into linked and unrelated.
   */
  referencedIds?: EditorReference[];
  /**
   * `_id`s of component instances inside the open item. Content tagged with
   * one of them (`previewAttrs` on a component's image) belongs to the open
   * item, not to another one.
   */
  componentIds?: string[];
  /**
   * The language of the editor's own interface. Absent when the editor does
   * not send one or sends a language the toolkit has no translations for.
   */
  uiLocale?: Locale;
  /**
   * The editor asks before the preview leaves the page: navigations are
   * stopped and reported as `navigation_blocked`, and
   * `prepr:allowNavigation` follows one. Absent for editors that do not
   * handle `navigation_blocked`.
   */
  navigationGuard?: boolean;
  /**
   * Image assets of the open item. Absent when the editor does not send
   * them, in which case images are only editable where the page tags them.
   */
  assets?: EditorAsset[];
}

const MAX_REFERENCES = 500;
const MAX_HREF_LENGTH = 8192;
const MAX_ASSETS = 500;
const MAX_ASSET_KEY_LENGTH = 2048;
const MAX_ASSET_FIELD_LENGTH = 512;

/** The editor's id list, or undefined when the value is not one. */
function parseIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .slice(0, MAX_REFERENCES)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * The editor's reference list, or undefined when the value is not one.
 * Entries without a non-empty string `id` and `field` are dropped.
 */
function parseReferences(value: unknown): EditorReference[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list: EditorReference[] = [];
  for (const entry of value.slice(0, MAX_REFERENCES)) {
    const id = (entry as { id?: unknown } | null)?.id;
    const field = (entry as { field?: unknown } | null)?.field;
    if (typeof id === 'string' && id && typeof field === 'string' && field) {
      list.push({ id, field });
    }
  }
  return list;
}

function boundedString(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value && value.length <= max
    ? value
    : undefined;
}

/**
 * The editor's asset list, or undefined when the value is not one. Entries
 * without a bounded non-empty string `key` and `field` are dropped, and so
 * is a malformed `entryId`.
 */
function parseAssets(value: unknown): EditorAsset[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list: EditorAsset[] = [];
  for (const entry of value.slice(0, MAX_ASSETS)) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as { key?: unknown; field?: unknown; entryId?: unknown };
    const key = boundedString(raw.key, MAX_ASSET_KEY_LENGTH);
    const field = boundedString(raw.field, MAX_ASSET_FIELD_LENGTH);
    if (!key || !field) continue;
    const entryId = boundedString(raw.entryId, MAX_ASSET_FIELD_LENGTH);
    list.push(entryId ? { key, field, entryId } : { key, field });
  }
  return list;
}

export interface IframeBridge {
  /** Announce readiness to the parent editor and attach listeners. */
  start(): void;
  stop(): void;
}

/**
 * Base domain whose subdomains may drive the toolbar. Editor hosts are
 * per-tenant (`acme.prepr.io`), so an exact list is impossible by design.
 *
 * The handshake grants control of preview/edit mode, so this must never be
 * open to any framing page: without the check, any site that iframes a
 * preview URL can race a `prepr:initVE` message on load, become the trusted
 * parent, and both drive toolbar state and receive the events posted back.
 */
const EDITOR_BASE_DOMAIN = 'prepr.io';

/**
 * Base domain of Prepr's pull-request environments, where a tenant editor
 * runs at `<tenant>.pr-<number>.prepr.dev`.
 */
const PR_EDITOR_BASE_DOMAIN = 'prepr.dev';

// A pull-request environment label: `pr-` followed by digits only.
const PR_LABEL = /^pr-\d+$/;

// One non-empty DNS label (no dots).
const isLabel = (label: string | undefined): boolean =>
  !!label && !label.includes('.');

/**
 * True for `https://<label>.prepr.io` — exactly one subdomain label — and for
 * `https://<label>.pr-<number>.prepr.dev`, a tenant editor in a Prepr
 * pull-request environment. HTTPS and the default port only.
 *
 * Parsed with `URL` rather than matched as a string. A raw
 * `origin.endsWith('.prepr.io')` accepts `https://attacker.com/?x=https://
 * acme.prepr.io` and plain-HTTP origins, and matching on the whole origin
 * string rather than the parsed hostname is how those slip through.
 *
 * The fixed depth additionally rules out nested hosts such as
 * `foo.stream.prepr.io` and `cdn.tracking.prepr.io`. Tenant editors are always
 * one label deep, so nothing legitimate is lost, and asset/CDN subdomains stay
 * unable to drive the toolbar even if content on them is ever attacker-shaped.
 */
export function isAllowedEditorOrigin(
  origin: string,
  allowed?: string[],
): boolean {
  // An explicit list opts out of the wildcard entirely (self-hosted editors).
  // `'*'` trusts any framing page; the opaque "null" origin of a sandboxed
  // frame is still refused, because postMessage cannot target it.
  if (allowed) {
    if (allowed.includes('*')) return origin !== 'null';
    return allowed.includes(origin);
  }

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }

  // `origin` from a MessageEvent is scheme://host[:port] — a non-default port
  // survives into url.port, and "null" (sandboxed/opaque) fails URL parsing.
  if (url.protocol !== 'https:' || url.port !== '') return false;

  const host = url.hostname;
  const suffix = `.${EDITOR_BASE_DOMAIN}`;
  if (host.endsWith(suffix)) return isLabel(host.slice(0, -suffix.length));

  const prSuffix = `.${PR_EDITOR_BASE_DOMAIN}`;
  if (!host.endsWith(prSuffix)) return false;
  const labels = host.slice(0, -prSuffix.length).split('.');
  return labels.length === 2 && isLabel(labels[0]) && PR_LABEL.test(labels[1]);
}

/**
 * Options of the bridge between the preview and the Prepr editor that frames
 * it. `createPreprPreview` runs the bridge; the type is exported for reference.
 */
export interface IframeBridgeOptions {
  /**
   * Replace the `*.prepr.io` wildcard with an exact origin list. Intended for
   * self-hosted editors; when set, the wildcard no longer applies. `['*']`
   * accepts any editor origin — see `PreprPreviewOptions.allowedEditorOrigins`.
   */
  allowedEditorOrigins?: string[];
  /**
   * Called when the editor selects a field and wants the preview to scroll to
   * it. Only fires for messages from the handshaked editor origin. The bridge
   * stays free of DOM lookups: the preview runtime supplies `scrollToField`.
   */
  onScrollToField?: (message: ScrollToFieldMessage) => void;
  /**
   * Called once the editor handshake is accepted, with the id of the content
   * item open in the editor when the editor sends one. Lets the preview tell
   * that item's fields apart from other items rendered on the same page
   * (navigation, an author card, related posts).
   */
  onHandshake?: (handshake: EditorHandshake) => void;
  /** The editor's reference list changed (`prepr:references`). */
  onReferences?: (
    referencedIds: EditorReference[],
    componentIds?: string[],
  ) => void;
  /** The editor's asset list changed (`assets` on `prepr:references`). */
  onAssets?: (assets: EditorAsset[]) => void;
  /**
   * The editor confirmed leaving the page for `href` after a
   * `navigation_blocked` (`prepr:allowNavigation`). `href` is a non-empty
   * string; its scheme is not checked here.
   */
  onAllowNavigation?: (href: string) => void;
  /**
   * The editor saved the open item (`prepr:itemChanged`), with that item's
   * id. The page shows stored content from its next render on.
   */
  onItemChanged?: (itemId: string) => void;
}

/**
 * Handshake with the parent Prepr editor and keep the store in sync with
 * editor-driven activation.
 *
 * `store` may be null: scroll restore and the origin handshake work on their
 * own, without a toolbar or any personalization state. The preview runtime
 * always passes a real store — a headless preview (`ui: false`) still carries
 * edit state — so the null case is for direct callers and tests.
 *
 * - `prepr:initVE`: accepted only from `https://<tenant>.prepr.io`, or from an
 *   exact origin in `allowedEditorOrigins` when that option is set. Restores
 *   the editor-saved scroll position and seeds preview + edit mode. `editMode`
 *   defaults to true; the editor may send false for preview-only. An
 *   optional `itemId` names the content item open in the editor and an
 *   optional `uiLocale` the editor's interface language; both are passed to
 *   `onHandshake`.
 * - `prepr:getScrollPosition`: replies with the current scroll offset.
 * - `prepr:scrollToField`: brings the element rendering a given field on
 *   screen, via the `onScrollToField` option.
 * - `prepr:allowNavigation`: follows a navigation the preview reported as
 *   `navigation_blocked`, via the `onAllowNavigation` option.
 * - Outbound `loaded` reports the resolved feature flags, so the editor can
 *   hide controls for features the site disabled.
 * - Ctrl/Cmd+S/P/L are swallowed — the browser save/print dialogs break the
 *   editor overlay.
 */
export function createIframeBridge(
  store: ToolbarStore | null,
  options: IframeBridgeOptions = {},
): IframeBridge {
  const allowedOrigins = options.allowedEditorOrigins;
  const onScrollToField = options.onScrollToField;
  const onHandshake = options.onHandshake;
  const onReferences = options.onReferences;
  const onAssets = options.onAssets;
  const onAllowNavigation = options.onAllowNavigation;
  const onItemChanged = options.onItemChanged;
  let parentOrigin: string | null = null;

  const onKeyDown = (event: KeyboardEvent): void => {
    const key = event.key.toLowerCase();
    const blocked =
      (event.ctrlKey || event.metaKey) && ['s', 'p', 'l'].includes(key);
    if (blocked) event.preventDefault();
  };

  const onMessage = (evt: MessageEvent): void => {
    // Only the framing editor may drive the preview: an allowed origin opened
    // in another frame or popup is not the editor of this page.
    if (evt.source !== window.parent) return;
    const data = evt?.data as EditorMessage | undefined;
    if (data?.event === EVENT_INIT && !parentOrigin) {
      // Validate BEFORE touching the store: this branch enables preview and
      // edit mode, so an unvalidated sender must not reach it.
      if (!isAllowedEditorOrigin(evt.origin, allowedOrigins)) {
        // Rejection is otherwise silent: no edit mode, no click handling, and
        // no events back to the editor. Name the origin so it can be allowlisted.
        debug.warn('ignored editor handshake from origin', evt.origin);
        return;
      }
      parentOrigin = evt.origin;
      // From here on, outbound events target this origin instead of '*'.
      setTrustedParentOrigin(parentOrigin);
      if (data.scrollPosition != null) {
        const top = data.scrollPosition;
        setTimeout(() => window.scrollTo(0, top), 1);
      }
      // Deliberately ignores `features.editMode`: that option gates the site's
      // own click-to-edit affordance, not the CMS driving its own preview
      // iframe. A consumer who disabled edit mode still gets a working visual
      // editor. See the JSDoc on PreprFeatures.editMode.
      store?.set({ previewMode: true, editMode: data.editMode ?? true });
      // Compared against `data-prepr-id` later, so anything but a non-empty
      // string is dropped and the preview falls back to treating every
      // element as part of the open item.
      const itemId =
        typeof data.itemId === 'string' && data.itemId
          ? data.itemId
          : undefined;
      const referencedIds = parseReferences(data.referencedIds);
      const componentIds = parseIds(data.componentIds);
      const uiLocale = isLocale(data.uiLocale) ? data.uiLocale : undefined;
      const navigationGuard = data.navigationGuard === true;
      const assets = parseAssets(data.assets);
      try {
        onHandshake?.({
          ...(itemId && { itemId }),
          ...(referencedIds && { referencedIds }),
          ...(componentIds && { componentIds }),
          ...(uiLocale && { uiLocale }),
          ...(navigationGuard && { navigationGuard }),
          ...(assets && { assets }),
        });
      } catch (error) {
        debug.warn('handshake handler failed', error as object);
      }
    }
    if (!parentOrigin || evt.origin !== parentOrigin) return;
    if (data?.event === EVENT_REFERENCES) {
      const assets = parseAssets(data.assets);
      if (assets) {
        try {
          onAssets?.(assets);
        } catch (error) {
          debug.warn('assets handler failed', error as object);
        }
      }
      const referencedIds = parseReferences(data.referencedIds);
      if (!referencedIds) return;
      try {
        onReferences?.(referencedIds, parseIds(data.componentIds));
      } catch (error) {
        debug.warn('references handler failed', error as object);
      }
    }
    if (data?.event === EVENT_GET_SCROLL_POSITION) {
      const currentScrollY =
        window.scrollY || document.documentElement.scrollTop;
      sendPreprEvent('getScrollPosition', { value: currentScrollY });
    }
    if (data?.event === EVENT_SCROLL_TO_FIELD) {
      // Both values reach a DOM selector, so a non-string is dropped here
      // rather than stringified further down.
      if (typeof data.field !== 'string' || !data.field) return;
      if (data.id !== undefined && typeof data.id !== 'string') return;
      const block =
        typeof data.block === 'number' && Number.isInteger(data.block)
          ? data.block
          : undefined;
      const entryId =
        typeof data.entryId === 'string' && data.entryId
          ? data.entryId
          : undefined;
      const fieldById =
        typeof data.fieldById === 'string' && data.fieldById
          ? data.fieldById
          : undefined;
      const asset =
        typeof data.asset === 'string' && data.asset ? data.asset : undefined;
      try {
        onScrollToField?.({
          field: data.field,
          id: data.id,
          block,
          entryId,
          fieldById,
          asset,
        });
      } catch (error) {
        // A throwing handler must not take down the message listener and with
        // it the rest of the editor integration.
        debug.warn('scrollToField handler failed', error as object);
      }
    }
    if (data?.event === EVENT_ALLOW_NAVIGATION) {
      const href = data.href;
      if (typeof href !== 'string' || !href || href.length > MAX_HREF_LENGTH) {
        return;
      }
      try {
        onAllowNavigation?.(href);
      } catch (error) {
        debug.warn('allowNavigation handler failed', error as object);
      }
    }
    if (data?.event === EVENT_ITEM_CHANGED) {
      if (typeof data.itemId !== 'string' || !data.itemId) return;
      try {
        onItemChanged?.(data.itemId);
      } catch (error) {
        debug.warn('itemChanged handler failed', error as object);
      }
    }
  };

  return {
    start(): void {
      // The only message sent before the handshake, so the parent origin is
      // unknown by definition and this is the one '*' target allowed. The
      // feature flags ride along so the editor can hide UI for features this
      // site turned off — they are static config, not content data.
      const features = store?.get().features;
      sendPreprEvent('loaded', features ? { features } : undefined, {
        allowUntrustedTarget: true,
      });
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('message', onMessage);
    },
    stop(): void {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('message', onMessage);
      // Drop the trust grant with the listeners, so a re-`start()` must
      // re-validate rather than inheriting a stale origin.
      parentOrigin = null;
      setTrustedParentOrigin(null);
    },
  };
}
