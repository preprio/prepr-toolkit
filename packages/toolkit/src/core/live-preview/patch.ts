import { isObject } from './guards';
import { vercelStegaSplit } from '@vercel/stega';

import {
  fieldKeyIn,
  isTextEntry,
  plainTextFromHtml,
  TEXT_BODY_FIELDS,
} from './field-name';
import type { LivePath, SnapshotIndex } from './index-snapshot';
import { fieldShapesIn, toFieldShape } from './field-shape';
import { moveEditLinks, type EntryPositions } from './edit-links';
import { resolveInternalLinks } from './internal-links';

const INDEX_SEGMENT = /^\d+$/;
// The field path arrives over postMessage; these would reach the prototype.
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

/** Values a push may write. Everything else goes through refetch. */
export type LiveScalar = string | number | boolean;

/** A structured field value, such as an asset. */
export interface LiveObject {
  [key: string]: LiveScalar | null | LiveObject;
}

/** Anything a `prepr:fieldChange` may carry. */
export type LiveValue = LiveScalar | null | LiveObject | LiveObject[];

/**
 * Fold `incoming` into `current` without changing its shape: only keys the
 * query selected are updated, since the pushed value comes from the editor.
 */
function mergeObject(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  let changed = false;
  const next: Record<string, unknown> = { ...current };
  for (const key of Object.keys(current)) {
    if (!(key in incoming) || incoming[key] === undefined) continue;
    const value =
      isObject(current[key]) && isObject(incoming[key])
        ? mergeObject(current[key], incoming[key])
        : incoming[key];
    if (value !== current[key]) {
      next[key] = value;
      changed = true;
    }
  }
  return changed ? next : current;
}

/** `incoming` with exactly the keys of `template`, missing ones as null. */
function shapeLike(
  template: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(template)) {
    const value = incoming[key];
    out[key] =
      value === undefined
        ? null
        : isObject(template[key]) && isObject(value)
          ? shapeLike(template[key], value)
          : value;
  }
  return out;
}

/** An image or file as the API returns it: its `url`, or typed `Asset`. */
function isAsset(value: unknown): boolean {
  return (
    isObject(value) &&
    (typeof value.url === 'string' || value.__typename === 'Asset')
  );
}

function hasId(list: unknown[], entry: Record<string, unknown>): boolean {
  return (
    entry._id !== undefined &&
    list.some((c) => isObject(c) && c._id === entry._id)
  );
}

function isAssetValue(value: unknown): boolean {
  return Array.isArray(value)
    ? value.length > 0 && value.every(isAsset)
    : isAsset(value);
}

/**
 * `next` with the assets of `current` that the editor no longer lists put
 * back where they were. Matched by `_id`; without one, nothing is put back.
 */
function keepRemovedAssets(current: unknown[], next: unknown[]): unknown[] {
  const listed = new Set<unknown>();
  for (const entry of next) {
    if (isObject(entry) && entry._id !== undefined) listed.add(entry._id);
  }
  let out = next;
  current.forEach((entry, position) => {
    if (!isObject(entry) || entry._id === undefined) return;
    if (listed.has(entry._id)) return;
    if (out === next) out = [...next];
    out.splice(Math.min(position, out.length), 0, entry);
  });
  return out;
}

/**
 * New value for a structured field. Tolerates a list for a single value and
 * the reverse, since the editor and the query may disagree on cardinality.
 *
 * Assets the editor removes stay in place: an image disappearing while the
 * editor picks its replacement would shift the layout under the pointer.
 * They go once another asset is picked for the field, or once the item is
 * saved and the page loads stored content.
 */
function mergeStructured(current: unknown, incoming: LiveValue): unknown {
  if (incoming === null || (Array.isArray(incoming) && !incoming.length)) {
    if (isAssetValue(current)) return current;
    if (Array.isArray(current)) return current.length ? [] : current;
    return null;
  }
  const list = (Array.isArray(incoming) ? incoming : [incoming]) as Array<
    Record<string, unknown>
  >;
  if (current === null || current === undefined) return incoming;
  if (Array.isArray(current)) {
    const template = current.find(isObject);
    const next = list.map((entry) => {
      const match = current.find(
        (c) => isObject(c) && c._id !== undefined && c._id === entry._id,
      );
      if (isObject(match)) return mergeObject(match, entry);
      // A key the editor did not send is null, not the first entry's value.
      return isObject(template) ? shapeLike(template, entry) : entry;
    });
    // A newly picked asset ends the wait: the list then shows what the
    // editor sends.
    if (
      !isAssetValue(current) ||
      list.some((entry) => !hasId(current, entry))
    ) {
      return next;
    }
    const kept = keepRemovedAssets(current, next);
    // Unchanged entries in the same order keep the list itself, so a push
    // that only removed assets changes nothing.
    return kept.length === current.length &&
      kept.every((entry, i) => entry === current[i])
      ? current
      : kept;
  }
  if (isObject(current)) return mergeObject(current, list[0]);
  return current;
}

function isPatchable(current: unknown): boolean {
  return (
    current === null ||
    typeof current === 'string' ||
    typeof current === 'number' ||
    typeof current === 'boolean'
  );
}

/** The value at `path`, or undefined where the path no longer exists. */
function nodeAt(root: unknown, path: LivePath): unknown {
  let node = root;
  for (const step of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string | number, unknown>)[step];
  }
  return node;
}

/**
 * The data keys an editor field path addresses below `start`, and the value
 * found there. The data holds the editor's API id or its snake_case GraphQL
 * name. The editor wraps a component's and a list's values in an `items`
 * segment the data does not have, so `items` is skipped unless the data
 * holds a field by that name.
 */
function resolveFieldPath(
  start: unknown,
  segments: string[],
): { steps: LivePath; node: unknown } {
  const steps: LivePath = [];
  let node = start;
  for (const segment of segments) {
    let step: string | number = segment;
    if (INDEX_SEGMENT.test(segment)) {
      step = Number(segment);
    } else if (node !== null && typeof node === 'object') {
      const key = Array.isArray(node)
        ? undefined
        : fieldKeyIn(node as Record<string, unknown>, segment);
      if (key === undefined && segment === 'items') continue;
      step = key ?? segment;
    }
    steps.push(step);
    node =
      node !== null && typeof node === 'object'
        ? (node as Record<string | number, unknown>)[step]
        : undefined;
  }
  return { steps, node };
}

function cloneNode(node: unknown): Record<string | number, unknown> {
  return Array.isArray(node)
    ? ([...node] as unknown as Record<number, unknown>)
    : { ...(node as Record<string, unknown>) };
}

/**
 * Write `field = value` on every indexed occurrence of `itemId`, cloning only
 * along changed paths. Returns `snapshot` itself when nothing changed.
 */
export function patchSnapshot(
  snapshot: unknown,
  index: SnapshotIndex,
  itemId: string,
  field: string,
  value: LiveValue,
): unknown {
  const paths = index.get(itemId);
  if (!paths?.length) return snapshot;

  let root = snapshot;
  let changed = false;

  const markChanged = () => {
    changed = true;
  };
  for (const path of paths) {
    for (const [target, targetValue] of expandTextBody(
      root,
      path,
      field,
      value,
    )) {
      root = patchAtPath(root, path, target, targetValue, markChanged);
    }
  }

  return changed ? root : snapshot;
}

/**
 * The field writes one change becomes. A Text entry's `body` also lands on
 * the `html` and `text` the query selected instead of, or next to, it.
 */
function expandTextBody(
  root: unknown,
  path: LivePath,
  field: string,
  value: LiveValue,
): Array<[string, LiveValue]> {
  const segments = field.split('.');
  if (segments[segments.length - 1] !== 'body' || typeof value !== 'string') {
    return [[field, value]];
  }
  const { node } = resolveFieldPath(nodeAt(root, path), segments.slice(0, -1));
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    return [[field, value]];
  }
  const record = node as Record<string, unknown>;
  if (!isTextEntry(record)) return [[field, value]];
  const prefix = segments.slice(0, -1);
  const writes: Array<[string, LiveValue]> = [];
  for (const { name, plain } of TEXT_BODY_FIELDS) {
    if (!(name in record)) continue;
    writes.push([
      [...prefix, name].join('.'),
      plain ? plainTextFromHtml(value) : value,
    ]);
  }
  return writes.length ? writes : [[field, value]];
}

function patchAtPath(
  root: unknown,
  path: LivePath,
  field: string,
  value: LiveValue,
  markChanged: () => void,
): unknown {
  // A dotted path addresses values with no `_id` of their own:
  // `content.3.body` is the body of the fourth dynamic content entry.
  const segments = field.split('.');
  if (segments.some((s) => FORBIDDEN_SEGMENTS.has(s))) return root;
  const { steps } = resolveFieldPath(nodeAt(root, path), segments);
  return writeAtPath(root, [...path, ...steps], value, markChanged);
}

/**
 * A structured value for an empty field, in the shape the rest of `root`
 * shows that field holds: the editor sends a single-asset field as a list.
 */
function emptyFieldValue(
  root: unknown,
  container: Record<string | number, unknown>,
  key: string | number,
  value: LiveValue,
): LiveValue {
  if (value === null || container[key] != null || Array.isArray(container)) {
    return value;
  }
  const typename =
    typeof container.__typename === 'string' ? container.__typename : null;
  const shape = fieldShapesIn(root)(typename, String(key));
  return toFieldShape(value, shape) as LiveValue;
}

/**
 * Write `value` at `fullPath`, cloning only along the path. The key must
 * already exist, scalars only replace scalars, and structured values keep
 * the queried shape.
 */
export function writeAtPath(
  root: unknown,
  fullPath: LivePath,
  value: LiveValue,
  markChanged: () => void = () => {},
): unknown {
  if (!fullPath.length) return root;
  if (fullPath.some((s) => FORBIDDEN_SEGMENTS.has(String(s)))) return root;
  const last = fullPath.length - 1;

  let node: unknown = root;
  for (let i = 0; i < last; i++) {
    if (node === null || typeof node !== 'object') return root;
    node = (node as Record<string | number, unknown>)[fullPath[i]];
  }
  if (node === null || typeof node !== 'object') return root;

  const container = node as Record<string | number, unknown>;
  const key = fullPath[last];
  if (!(key in container)) return root;
  let next: unknown;
  if (value === null || typeof value === 'object') {
    next = mergeStructured(
      container[key],
      emptyFieldValue(root, container, key, value),
    );
  } else if (!isPatchable(container[key])) {
    return root;
  } else {
    const linked =
      typeof value === 'string'
        ? resolveInternalLinks(container[key], value)
        : value;
    next = keepEditLink(container[key], linked);
  }
  if (container[key] === next) return root;

  const newRoot = cloneNode(root);
  let cursor = newRoot;
  for (let i = 0; i < last; i++) {
    const child = cloneNode(cursor[fullPath[i]]);
    cursor[fullPath[i]] = child;
    cursor = child;
  }
  cursor[key] = next;
  markChanged();
  return newRoot;
}

// --- List changes -----------------------------------------------------------

/** One entry of a `prepr:listChange`, in the editor's order. */
export interface LiveListEntry {
  /** Stored id, or a temporary `tmp:` id for an entry added before save. */
  _id: string;
  __typename?: string;
  /** Text entries only. */
  body?: string;
  format?: string | null;
  /** A new entry's type as the editor names it (`Side by side`). */
  typeName?: string;
  /** A new entry's field values, shaped as the API returns them. */
  fields?: Record<string, unknown>;
}

/** Builds a new list entry in the queried shape, or returns undefined. */
export type LiveEntryBuilder = (
  entry: LiveListEntry,
) => Record<string, unknown> | undefined;

function listKeysOf(entry: unknown): string[] {
  if (!isObject(entry)) return [];
  const keys: string[] = [];
  if (typeof entry._id === 'string') keys.push(entry._id);
  const first = Array.isArray(entry.items) ? entry.items[0] : null;
  if (isObject(first) && typeof first._id === 'string') {
    keys.push(first._id);
  }
  return keys;
}

/**
 * A new Text entry in its siblings' queried shape. Links to items and assets
 * show as their text and the edit marker is missing until save.
 */
function buildText(
  entry: LiveListEntry,
  template: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const body =
    typeof entry.body === 'string'
      ? resolveInternalLinks(null, entry.body)
      : '';
  const full: Record<string, unknown> = {
    __typename: 'Text',
    _id: entry._id,
    body,
    html: body,
    text: plainTextFromHtml(body),
    format: entry.format ?? null,
  };
  if (!template) return full;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(template)) {
    out[key] = key in full ? full[key] : null;
  }
  return out;
}

/**
 * The editor's index of an entry a list change placed, which differs from
 * its index in the response when the list holds entries the page cannot
 * render (a new entry of a type the query does not select). A later list
 * change in the same log moves its links from there.
 */
const editorIndex = new WeakMap<object, number>();

/**
 * Rebuild one list in the editor's order, reusing existing entry objects.
 * Returns `current` when no editor id matches: ids that no longer line up
 * (right after a save) must not empty the list.
 *
 * `listPaths` is the path from each item above the list down to the list,
 * so an entry that lands on another index can take its edit links along.
 */
function syncList(
  current: unknown,
  entries: LiveListEntry[],
  build?: LiveEntryBuilder,
  listPaths: EntryPositions = new Map(),
): unknown {
  // A list in a component added before save is null until its first entry.
  if (current === null || current === undefined) {
    const built = syncList([], entries, build) as unknown[];
    return built.length ? built : current;
  }
  if (!Array.isArray(current)) return current;
  const byKey = new Map<string, unknown>();
  const indexOf = new Map<unknown, number>();
  const templates = new Map<string, Record<string, unknown>>();
  for (const [i, c] of current.entries()) {
    indexOf.set(c, i);
    // Also match an assets entry by its first asset's `_id`: the editor and
    // the page may be on different sides of an id change and must still meet.
    for (const key of listKeysOf(c)) byKey.set(key, c);
    if (isObject(c) && typeof c.__typename === 'string') {
      if (!templates.has(c.__typename)) templates.set(c.__typename, c);
    }
  }
  // The editor sends an empty list only when the last entry was removed.
  if (!entries.length) return current.length ? [] : current;
  if (current.length && !byKey.size) return current;
  if (current.length && !entries.some((e) => byKey.has(e._id))) return current;

  const next: unknown[] = [];
  for (const [to, entry] of entries.entries()) {
    const existing = byKey.get(entry._id);
    const built =
      existing === undefined && entry.fields ? build?.(entry) : undefined;
    if (existing !== undefined) {
      // Edit links count entries the way the editor does, including ones
      // this page cannot render, so the editor's index is the one to use.
      const placed = isObject(existing) ? editorIndex.get(existing) : undefined;
      const from = placed ?? indexOf.get(existing)!;
      const moved =
        from === to
          ? existing
          : moveEditLinks(existing, positionsAt(listPaths, from), to);
      if (typeof moved === 'object' && moved !== null) {
        editorIndex.set(moved, to);
      }
      next.push(moved);
    } else if (built) {
      next.push(built);
    } else if (entry.__typename === 'Text') {
      next.push(buildText(entry, templates.get('Text')));
    }
  }
  const same =
    next.length === current.length && next.every((n, i) => n === current[i]);
  return same ? current : next;
}

/** `listPaths` extended down to the entry at `index`. */
function positionsAt(listPaths: EntryPositions, index: number): EntryPositions {
  const positions = new Map<string, (string | number)[]>();
  for (const [id, path] of listPaths) positions.set(id, [...path, index]);
  return positions;
}

/**
 * The path from each item on the way to the list at `fullPath` down to that
 * list, keyed by the item's `_id`.
 */
function listPathsTo(root: unknown, fullPath: LivePath): EntryPositions {
  const paths = new Map<string, (string | number)[]>();
  let node: unknown = root;
  for (let depth = 0; depth < fullPath.length; depth++) {
    if (isObject(node) && typeof node._id === 'string') {
      paths.set(node._id, fullPath.slice(depth));
    }
    node =
      node !== null && typeof node === 'object'
        ? (node as Record<string | number, unknown>)[fullPath[depth]!]
        : undefined;
  }
  return paths;
}

/** Apply a list change at `<owner>.<field>` on every occurrence of `itemId`. */
export function syncListSnapshot(
  snapshot: unknown,
  index: SnapshotIndex,
  itemId: string,
  field: string,
  entries: LiveListEntry[],
): unknown {
  const paths = index.get(itemId);
  if (!paths?.length) return snapshot;
  const fieldPath = field.split('.');
  if (fieldPath.some((s) => FORBIDDEN_SEGMENTS.has(s))) return snapshot;

  let root = snapshot;
  for (const path of paths) {
    // Resolved like a field change, so the list is found under its
    // snake_case key and past the editor's `items` segments.
    const { steps } = resolveFieldPath(nodeAt(root, path), fieldPath);
    root = syncListAtPath(root, [...path, ...steps], entries);
  }
  return root;
}

/** Apply a list change at `fullPath`, cloning only along that path. */
export function syncListAtPath(
  root: unknown,
  fullPath: LivePath,
  entries: LiveListEntry[],
  build?: LiveEntryBuilder,
): unknown {
  if (!fullPath.length) return root;
  if (fullPath.some((s) => FORBIDDEN_SEGMENTS.has(String(s)))) return root;
  let node: unknown = root;
  for (const key of fullPath) {
    node =
      node !== null && typeof node === 'object'
        ? (node as Record<string | number, unknown>)[key]
        : undefined;
  }
  const next = syncList(node, entries, build, listPathsTo(root, fullPath));
  if (next === node) return root;
  const newRoot = cloneNode(root);
  let cursor = newRoot;
  for (let i = 0; i < fullPath.length - 1; i++) {
    const child = cloneNode(cursor[fullPath[i]]);
    cursor[fullPath[i]] = child;
    cursor = child;
  }
  cursor[fullPath[fullPath.length - 1]] = next;
  return newRoot;
}

/**
 * Carry the replaced text's hidden edit link onto pushed text, which has
 * none, so the element stays click-to-edit while the editor types.
 */
export function keepEditLink(current: unknown, value: LiveValue): LiveValue {
  if (typeof current !== 'string' || typeof value !== 'string') return value;
  const { encoded } = vercelStegaSplit(current);
  if (!encoded || vercelStegaSplit(value).encoded) return value;
  return value + encoded;
}
