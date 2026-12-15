'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useState } from 'react';

import { ENCODED_SELECTOR } from '../core/constants';
import type { LiveFetcher, LiveStore } from '../core/live-preview';
import type { LivePatch } from '../core/live-preview/normalize-query';
import { createScopedLogger } from '../core/utils';
import { createLiveStarter, isFramed } from '../core/live-preview/starter';
import { syncPreprLiveLog } from './live-action';

const debug = createScopedLogger('live-preview:next');

// No wait by default: the Prepr editor pauses before it sends a change, and
// renders run one at a time, so a second pause here only delays the preview.
const LOG_SYNC_DEBOUNCE_MS = 0;

// Floor for how long changes may wait while an editor keeps typing.
const MIN_SYNC_MAX_WAIT_MS = 600;

const debounceOf = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : LOG_SYNC_DEBOUNCE_MS;

export interface LivePreviewConfig {
  /**
   * Pass your preview flag; never `true` on a production deployment.
   * Defaults to false: nothing starts and `useLive` is a passthrough.
   */
  enabled?: boolean;
  /** Runs registered queries against Prepr GraphQL in preview mode. */
  fetcher?: LiveFetcher;
  /** Exact editor origins, replacing the `*.prepr.io` default. */
  allowedEditorOrigins?: string[];
  /** Your preview token uses GraphQL strict mode; see the toolbar option. */
  strictMode?: boolean;
}

export interface PreprRefreshProps {
  /** Pass your preview flag; never `true` on a production deployment. */
  enabled?: boolean;
  /** Exact editor origins, replacing the `*.prepr.io` default. */
  allowedEditorOrigins?: string[];
  /** Your preview token uses GraphQL strict mode; see the toolbar option. */
  strictMode?: boolean;
  /**
   * How long typing must pause, in milliseconds, before the unsaved changes
   * go to the server. Default 0: a change goes out as soon as the editor
   * sends it, which it does after a pause of its own. Renders run one at a
   * time either way; raise this when a render is expensive, to have fewer of
   * them. While typing continues, changes still go out at least every four
   * times this value (600 ms at the least), so the preview never stalls
   * until a pause.
   */
  syncDebounceMs?: number;
}

export interface UseLiveOptions {
  /** Query (string or DocumentNode) passed as-is to the fetcher. */
  query?: unknown;
  variables?: Record<string, unknown>;
}

// Enabled only by the caller's preview flag, so a framed production page
// never takes changes from anyone.
const starter = createLiveStarter({
  storeOptions() {
    const skipped = new Set(quarantined());
    // Looking a change up serializes it, on every keystroke: only worth it
    // when something was set aside.
    return skipped.size
      ? { accept: (patch) => !skipped.has(patchKey(patch)) }
      : {};
  },
  onStart: (store) => watchClientRenders(store),
  onReset() {
    recovering = false;
    refreshUnsupported = false;
  },
});

/**
 * Turn live preview on for `useLive`. Call once on the client with your
 * preview flag as `enabled`. Without a fetcher, saves do not refetch. Not
 * needed when `PreprRefresh` is enabled.
 */
export function initLivePreview(config: LivePreviewConfig = {}): void {
  if (!config.enabled || !isFramed()) return;
  starter.configure(config);
  const { fetcher } = config;
  void starter.start().then((started) => {
    if (fetcher) started.setFetcher(fetcher);
  });
}

// A layout effect registers new data before the browser paints, so a route
// that re-renders with new data never shows it without the unsaved changes
// for a frame. On the server, where layout effects do not run, a plain effect
// avoids React's warning about them.
const useRegistrationEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Register a query result for live preview. Field changes re-render
 * instantly; saves refetch `{ query, variables }` when given. A passthrough
 * until live preview is enabled and outside the editor iframe. The data must
 * select `_id` on every level that should update.
 */
export function useLive<T>(data: T, opts?: UseLiveOptions): T {
  // Keyed by the data it was derived from: a snapshot of earlier data is
  // never returned for new data, also while live preview has not started.
  const [live, setLive] = useState(() => ({ source: data, value: data }));

  useRegistrationEffect(() => {
    if (!isFramed()) return;
    let unregister: (() => void) | null = null;
    const stopWaiting = starter.whenLive((started) => {
      const registration = started.register(data, opts);
      const update = () =>
        setLive({ source: data, value: registration.getSnapshot() as T });
      update();
      const unsubscribe = registration.subscribe(update);
      unregister = () => {
        unsubscribe();
        registration.unregister();
      };
    });
    return () => {
      stopWaiting();
      unregister?.();
    };
    // opts changes identity every render but is only read at registration.
  }, [data]);

  return isFramed() && live.source === data ? live.value : data;
}

/**
 * Keeps server components in step with the Prepr editor: unsaved changes
 * re-render the route, where `normalizeQuery` applies them; a save refreshes
 * it. Mount once in the root layout with your preview flag as `enabled`.
 * Use this or `useLive` with a `query`, not both: a save would refetch and
 * refresh.
 */
export function PreprRefresh({
  enabled = false,
  allowedEditorOrigins: origins,
  strictMode: strict = false,
  syncDebounceMs,
}: PreprRefreshProps): null {
  const router = useRouter();
  // Joined so a new array literal each render doesn't restart the effect.
  const originsKey = origins?.join(' ');

  useEffect(() => {
    if (!enabled || !isFramed()) return;
    starter.configure({
      strictMode: strict,
      allowedEditorOrigins: originsKey?.split(' '),
    });
    const sync = createLogSync(debounceOf(syncDebounceMs));
    let unsubscribe: (() => void) | null = null;
    let active = true;
    void starter.start().then((started) => {
      if (!active) return;
      const offLog = started.onLogChange((log) => {
        if (log.length) sync.schedule(log);
        else sync.reset();
      });
      const offInvalidate = started.onInvalidate(() => {
        // Also for a save without unsaved changes, before the refresh: any
        // response the server kept for this revision predates the save.
        sync.newRevision();
        router.refresh();
      });
      unsubscribe = () => {
        offLog();
        offInvalidate();
      };
    });
    return () => {
      active = false;
      unsubscribe?.();
      sync.cancel();
    };
  }, [enabled, originsKey, strict, syncDebounceMs, router]);

  return null;
}

// Characters Prepr's hidden edit links are made of.
const STEGA_CHARS = /[\u200b-\u200d\u2060-\u2064\ufeff]/;
const RENDER_SETTLE_MS = 1000;
const RENDER_POLL_MS = 100;

/**
 * Whether the page shows Prepr content: elements the visual editor tagged,
 * or text that still carries hidden edit links. An error page shows none.
 */
function showsPreprContent(): boolean {
  return (
    document.querySelector(ENCODED_SELECTOR) !== null ||
    // Visible text only: inline scripts carry the route's data, edit links
    // included, even when the route rendered its error page.
    STEGA_CHARS.test(document.body?.innerText ?? '')
  );
}

/** Calls `onBreak` once the page loses its Prepr content; returns a stop. */
function watchUntilSettled(onBreak: () => void): () => void {
  // A page without Prepr content after the editor followed a link is a
  // different page, not a broken render.
  const pathname = window.location.pathname;
  const interval = setInterval(() => {
    if (showsPreprContent()) return;
    clearInterval(interval);
    if (window.location.pathname === pathname) onBreak();
  }, RENDER_POLL_MS);
  return () => clearInterval(interval);
}

// Changes that broke the page, kept for this tab across the reload that
// recovers from them. The editor sends its unsaved changes again after the
// reload; these are left out until the item is saved or the value changes.
const QUARANTINE_KEY = '__prepr_live_quarantine';
const MAX_QUARANTINED = 50;

function quarantined(): string[] {
  try {
    const stored: unknown = JSON.parse(
      sessionStorage.getItem(QUARANTINE_KEY) ?? '[]',
    );
    return Array.isArray(stored)
      ? stored.filter((key): key is string => typeof key === 'string')
      : [];
  } catch {
    return [];
  }
}

function setQuarantined(keys: string[]): void {
  try {
    if (keys.length) {
      sessionStorage.setItem(
        QUARANTINE_KEY,
        JSON.stringify(keys.slice(-MAX_QUARANTINED)),
      );
    } else {
      sessionStorage.removeItem(QUARANTINE_KEY);
    }
  } catch {
    // Storage blocked: recovery still reloads, it only cannot skip the change.
  }
}

const patchKey = (patch: LivePatch): string => JSON.stringify(patch);

const CLIENT_RENDER_MS = 300;

let recovering = false;

// Set once the server answers that its Next.js version cannot re-render with
// unsaved changes; it stays that way for the life of the page.
let refreshUnsupported = false;

/** Sets the changes since the last good render aside and reloads the frame. */
function recoverFrom(log: LivePatch[], lastGood: LivePatch[]): void {
  if (recovering) return;
  recovering = true;
  debug.warn('a live change broke the page; reloading without it');
  const good = new Set(lastGood.map(patchKey));
  const broken = log.map(patchKey).filter((key) => !good.has(key));
  setQuarantined([...quarantined(), ...broken]);
  window.location.reload();
}

/**
 * Client components (`useLive`) re-render as soon as a change arrives, and
 * one that throws makes Next.js replace the whole layout, `PreprRefresh`
 * included, with its error page. So this watch lives with the store.
 */
function watchClientRenders(watched: LiveStore): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let watching: LivePatch[] = [];
  let lastGood: LivePatch[] = [];
  watched.onLogChange((log) => {
    // The previous change rendered and the page still shows Prepr content:
    // it counts as good even though its window is cut short, so a break
    // during continuous typing sets aside only the changes after it.
    if (timer && showsPreprContent()) lastGood = watching;
    if (timer) clearTimeout(timer);
    timer = null;
    if (!log.length) {
      lastGood = [];
      setQuarantined([]);
      return;
    }
    if (!showsPreprContent()) return;
    watching = log;
    // A page without Prepr content after the editor followed a link is a
    // different page, not a broken render.
    const pathname = window.location.pathname;
    timer = setTimeout(() => {
      timer = null;
      if (showsPreprContent()) lastGood = log;
      else if (window.location.pathname === pathname)
        recoverFrom(log, lastGood);
    }, CLIENT_RENDER_MS);
  });
}

/**
 * A random name for the saved content the editor's unsaved changes apply to.
 * Random rather than a timestamp, so nobody can guess one and have the server
 * keep a response under it ahead of time.
 */
function createRevision(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Sends the latest log after `debounceMs` without a newer one, one request
 * at a time, so renders never pile up behind fast typing and the last state
 * always reaches the server.
 * The next log goes out as soon as the previous re-render has answered.
 *
 * A component that throws on an unsaved value makes Next.js replace the route
 * with its error page, which a refresh does not undo. When a re-render loses
 * all Prepr content, the changes since the last good render are set aside and
 * the frame reloads, so a live edit never leaves the editor with a broken
 * page.
 */
function createLogSync(debounceMs: number) {
  // Longest a log waits for typing to pause before it is sent anyway.
  const maxWaitMs = Math.max(debounceMs * 4, MIN_SYNC_MAX_WAIT_MS);
  let waitingSince: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let pending: LivePatch[] | null = null;
  let cancelled = false;
  // Bumped on cancel, so a render that answers afterwards is not watched.
  let generation = 0;
  let lastGood: LivePatch[] = [];
  // Ends the watch over the render that is still in flight.
  let stopInFlight: (() => void) | null = null;
  // Ends the watch over the previous render, which is still landing; `good`
  // says whether it came back unbroken.
  let endSettling: ((good: boolean) => void) | null = null;
  let settlingWatched = false;
  // Sent with every log. The server reuses a Prepr response only within one
  // revision, and a save starts a new one, so a response kept by any server
  // instance before the save never shows after it.
  let revision = createRevision();

  const stopAll = (): void => {
    stopInFlight?.();
    stopInFlight = null;
    endSettling?.(false);
  };

  const send = async (incoming: LivePatch[]): Promise<void> => {
    if (refreshUnsupported) return;
    const skipped = new Set(quarantined());
    const log = skipped.size
      ? incoming.filter((patch) => !skipped.has(patchKey(patch)))
      : incoming;
    if (!log.length) return;
    inFlight = true;
    const sentIn = generation;
    // A render that is still landing may have broken the page since its last
    // check, so its watch carries over instead of starting from what shows.
    const shows = showsPreprContent();
    const watch = (endSettling !== null && settlingWatched) || shows;
    // It answered and the page still shows Prepr content: it counts as good
    // even though its window is cut short, so a break during continuous
    // typing sets aside only the changes after it.
    endSettling?.(shows);
    // Watched on a timer rather than after the action: when an error page
    // replaces the layout mid-render, the action's promise never settles.
    const stopWatching = watch
      ? watchUntilSettled(() => recoverFrom(log, lastGood))
      : () => {};
    stopInFlight = stopWatching;
    let failed = false;
    let supported = true;
    try {
      supported = (await syncPreprLiveLog(log, { revision })) !== false;
    } catch (error) {
      failed = true;
      debug.log('sending unsaved changes failed', error as object);
    }
    inFlight = false;
    if (sentIn === generation) {
      stopInFlight = null;
      watchSettling(log, watch, failed, supported, stopWatching);
    }
    if (pending && !cancelled && !recovering && !refreshUnsupported) {
      const next = pending;
      pending = null;
      void send(next);
    }
  };

  const watchSettling = (
    log: LivePatch[],
    watch: boolean,
    failed: boolean,
    supported: boolean,
    stopWatching: () => void,
  ): void => {
    if (!supported) {
      // Next.js before 16 cannot re-render a route from an action; the page
      // updates on save only, so nothing is sent or watched from here on.
      debug.log('this Next.js version cannot re-render with unsaved changes');
      refreshUnsupported = true;
      stopWatching();
      return;
    }
    if (recovering) {
      stopWatching();
      return;
    }
    // Streamed parts of the render land after the action answers. The watch
    // stays on for them without holding back the next log.
    const settle = setTimeout(() => end(true), RENDER_SETTLE_MS);
    const end = (good: boolean): void => {
      clearTimeout(settle);
      stopWatching();
      endSettling = null;
      settlingWatched = false;
      if (good && !failed && !recovering) lastGood = log;
    };
    endSettling = end;
    settlingWatched = watch;
  };

  return {
    schedule(log: LivePatch[]): void {
      if (refreshUnsupported) return;
      cancelled = false;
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
          else void send(log);
        },
        Math.max(0, Math.min(debounceMs, left)),
      );
    },
    /**
     * Drops what waits to be sent and stops watching renders, so nothing
     * reloads the frame after the route changed or the component unmounted.
     */
    cancel(): void {
      cancelled = true;
      generation++;
      pending = null;
      waitingSince = null;
      if (timer) clearTimeout(timer);
      timer = null;
      stopAll();
    },
    /** The saved content changed: responses kept until now are stale. */
    newRevision(): void {
      revision = createRevision();
    },
    /** After a save: the stored content is what renders now. */
    reset(): void {
      this.newRevision();
      this.cancel();
      lastGood = [];
      setQuarantined([]);
    },
  };
}
