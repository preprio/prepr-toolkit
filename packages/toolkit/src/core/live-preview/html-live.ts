import { HEADER_LIVE_RENDER } from '../constants';
import { createScopedLogger } from '../utils';
import { createLiveBridge } from './bridge-events';
import { createLiveStore, type LiveStore } from './live-store';
import { morphElement } from './morph';
import type { LivePatch } from './normalize-query';

const debug = createScopedLogger('live-preview:html');

const COMPLETE_DOCUMENT = /<\/html>\s*$/i;

// No wait by default: the Prepr editor pauses before it sends a change, and
// renders run one at a time, so a second pause here only delays the preview.
const SYNC_DEBOUNCE_MS = 0;

// Floor for how long changes may wait while an editor keeps typing.
const MIN_SYNC_MAX_WAIT_MS = 600;

/** Options of `startHtmlLivePreview`. */
export interface HtmlLivePreviewOptions {
  /**
   * Replace the `*.prepr.io` editor-origin wildcard with an exact list, as
   * the toolbar's option of the same name.
   */
  allowedEditorOrigins?: string[];
  /** See the toolbar's `strictMode`. */
  strictMode?: boolean;
  /**
   * How long typing must pause, in milliseconds, before the page is
   * requested with the unsaved changes. Default 0: the page is requested as
   * soon as the editor sends a change, which it does after a pause of its
   * own. Requests run one at a time either way; raise this when a render is
   * expensive, to have fewer of them. While typing continues, the page is
   * still requested at least every four times this value (600 ms at the
   * least), so the preview never stalls until a pause.
   */
  syncDebounceMs?: number;
}

/** Handle on a running HTML live preview. */
export interface HtmlLivePreview {
  /** Stops listening to the editor; the page keeps its current content. */
  stop(): void;
}

/**
 * Live preview for server-rendered pages without a client framework (Astro,
 * or any HTML-first site): while an editor types, the page is requested
 * again from the server with the unsaved changes in the request body, and
 * only the parts of the DOM that changed are updated. On save the page is
 * requested without changes. The server applies them with `normalizeQuery`;
 * see `readLiveLogFromRequest`.
 *
 * A no-op outside the Prepr editor's preview iframe.
 */
export function startHtmlLivePreview(
  options: HtmlLivePreviewOptions = {},
): HtmlLivePreview {
  if (typeof window === 'undefined' || window.self === window.top) {
    return { stop() {} };
  }
  const store: LiveStore = createLiveStore();
  const bridge = createLiveBridge(store, {
    allowedEditorOrigins: () => options.allowedEditorOrigins,
    strictMode: () => options.strictMode,
  });
  bridge.start();

  const debounceMs =
    typeof options.syncDebounceMs === 'number' &&
    Number.isFinite(options.syncDebounceMs) &&
    options.syncDebounceMs >= 0
      ? options.syncDebounceMs
      : SYNC_DEBOUNCE_MS;
  // Longest a change waits for typing to pause before the page is requested.
  const maxWaitMs = Math.max(debounceMs * 4, MIN_SYNC_MAX_WAIT_MS);
  let waitingSince: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let pending: LivePatch[] | null = null;
  let stopped = false;

  const render = async (log: LivePatch[]): Promise<void> => {
    inFlight = true;
    try {
      const response = await fetch(window.location.href, {
        method: log.length ? 'POST' : 'GET',
        headers: log.length
          ? { 'Content-Type': 'application/json', [HEADER_LIVE_RENDER]: '1' }
          : {},
        body: log.length ? JSON.stringify({ log }) : undefined,
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = await response.text();
      if (stopped) return;
      // A render that throws midway still arrives as a 200 when the page
      // streams, cut off where it failed. Applying it would blank the rest of
      // the page, so the editor keeps the last complete render instead.
      if (!COMPLETE_DOCUMENT.test(html)) {
        throw new Error('incomplete page; a component failed to render');
      }
      const next = new DOMParser().parseFromString(html, 'text/html');
      if (next.title && next.title !== document.title)
        document.title = next.title;
      morphElement(document.body, next.body);
    } catch (error) {
      debug.log('re-render failed', error as object);
    } finally {
      inFlight = false;
    }
    if (pending && !stopped) {
      const queued = pending;
      pending = null;
      void render(queued);
    }
  };

  const schedule = (log: LivePatch[]): void => {
    if (timer) clearTimeout(timer);
    // Without a cap, an editor who keeps typing faster than the debounce
    // sees nothing until they stop.
    waitingSince ??= Date.now();
    const left = waitingSince + maxWaitMs - Date.now();
    timer = setTimeout(
      () => {
        timer = null;
        waitingSince = null;
        if (inFlight) pending = log;
        else void render(log);
      },
      Math.max(0, Math.min(debounceMs, left)),
    );
  };

  const offLog = store.onLogChange((log) => {
    // A cleared log means a save; the invalidation below re-renders.
    if (log.length) schedule(log);
  });
  const offInvalidate = store.onInvalidate(() => schedule([]));

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      offLog();
      offInvalidate();
      bridge.stop();
    },
  };
}
