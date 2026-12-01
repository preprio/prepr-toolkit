import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowRef,
  unref,
  type ComputedRef,
  type Ref,
} from 'vue';

import type { LivePatch, applyPatchLog } from '../core/live-preview';
import type { QueryInput } from '../core/live-preview/query-document';
import { annotateEditLinks } from '../core/live-preview/edit-links';
import { createLiveStarter, isFramed } from '../core/live-preview/starter';

export interface UseNormalizedQueryOptions {
  /**
   * Pass your preview flag; never `true` on a production deployment.
   * Defaults to false: the data is returned unchanged.
   */
  enabled?: boolean;
  /** Called when the editor saves, e.g. `refresh` from `useAsyncData`. */
  onSave?: () => void;
  /** Exact editor origins, replacing the `*.prepr.io` default. */
  allowedEditorOrigins?: string[];
  /** See the toolbar's `strictMode`. */
  strictMode?: boolean;
  /** Which operation to use when the query document holds more than one. */
  operationName?: string;
}

const MAX_SAVED_ENTRIES = 500;

let applyLog: typeof applyPatchLog | null = null;
const log = shallowRef<LivePatch[]>([]);
// A save clears the live log at once, but the saved content only reaches the
// page with the data `onSave` reloads, 150 ms later at the earliest, and never
// without `onSave`. The saved changes are kept here and replayed onto data
// loaded before the save, so the page does not show the pre-save content in
// between. `savedDropped` counts entries trimmed off the front, so positions
// recorded by a query stay valid.
const saved = shallowRef<LivePatch[]>([]);
let savedDropped = 0;

const live = createLiveStarter({
  onStart(store, runtime) {
    applyLog = runtime.applyPatchLog;
    store.onLogChange((next) => {
      if (!next.length && log.value.length) {
        const all = [...saved.value, ...log.value];
        const excess = Math.max(0, all.length - MAX_SAVED_ENTRIES);
        savedDropped += excess;
        saved.value = all.slice(excess);
      }
      log.value = next;
    });
  },
  onReset() {
    applyLog = null;
    log.value = [];
    saved.value = [];
    savedDropped = 0;
  },
});

/**
 * Show the Prepr editor's unsaved changes in a Nuxt page, applied in the
 * browser while the editor types:
 *
 * ```ts
 * const page = useNormalizedQuery(GetPageDocument, data, {
 *   enabled: isPreview,
 *   onSave: refresh,
 * });
 * ```
 *
 * Returns the data unchanged on the server and outside the editor iframe.
 * Select `_id` on every item and component that should update.
 */
export function useNormalizedQuery<T>(
  query: QueryInput,
  data: Ref<T> | T,
  options: UseNormalizedQueryOptions = {},
): ComputedRef<T> {
  if (!options.enabled) return computed(() => unref(data) as T);
  // On the server too, so the hydrated page matches: click-to-edit then
  // finds list entries by id.
  const { operationName } = options;
  const annotated = computed(() =>
    annotateEditLinks(unref(data) as T, query, operationName),
  );
  if (!isFramed()) return annotated;
  live.configure(options);
  void live.start();
  if (options.onSave && getCurrentScope()) {
    const onSave = options.onSave;
    let offInvalidate: (() => void) | null = null;
    const stopWaiting = live.whenLive((started) => {
      offInvalidate = started.onInvalidate(() => onSave());
    });
    onScopeDispose(() => {
      stopWaiting();
      offInvalidate?.();
    });
  }
  // Saves recorded before `data` last changed are already in it; only the
  // ones since are replayed.
  let source = unref(data);
  let savedFrom = savedDropped + saved.value.length;
  // The log only fills once `applyLog` is loaded.
  return computed(() => {
    const value = annotated.value;
    const savedNow = saved.value;
    const raw = unref(data);
    if (raw !== source) {
      source = raw;
      savedFrom = savedDropped + savedNow.length;
    }
    const pending = [
      ...savedNow.slice(Math.max(0, savedFrom - savedDropped)),
      ...log.value,
    ];
    return pending.length && applyLog
      ? applyLog(query, value, pending, operationName)
      : value;
  });
}
