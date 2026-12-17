import { isObject } from './guards';
import {
  legacyStegaEncode,
  vercelStegaDecode,
  vercelStegaEncode,
  vercelStegaSplit,
} from '@vercel/stega';

import {
  collectFields,
  readQueryDocument,
  type QueryDocument,
  type QueryInput,
  type QuerySelection,
} from './query-document';

/** Edit-link parameter naming the list entry that holds the text. */
const ENTRY_PARAM = 'entry';

interface Context {
  doc: QueryDocument | null;
  /** `_id` of the nearest item or component above this value. */
  ownerId?: string;
  /** API field path from that owner down to this value. */
  path: string[];
  /** `_id` of the nearest list entry above this value. */
  entryId?: string;
  /** Field path of that entry, relative to its owner. */
  entryField?: string;
  /** The owner of that entry. */
  entryOwnerId?: string;
  /** Inside an `Assets` entry, whose assets are not entries of their own. */
  inAssets?: boolean;
}

// The only field path the editor focuses an entry by: a field of the open
// item and the entry's index (`content.3`). Deeper entries are found by id.
const TOP_LEVEL_ENTRY = /^[A-Za-z0-9_]+\.\d+$/;

/**
 * The id the editor knows a list entry by: its `_id`, or for an `Assets`
 * entry in dynamic content (which has none) its first asset's.
 */
function entryIdOf(element: unknown): string | undefined {
  if (!isObject(element)) return undefined;
  if (typeof element._id === 'string') return element._id;
  if (element.__typename !== 'Assets' || !Array.isArray(element.items)) {
    return undefined;
  }
  const first: unknown = element.items[0];
  return isObject(first) && typeof first._id === 'string'
    ? first._id
    : undefined;
}

/**
 * Encodes an edit link the way Prepr's API does: two hidden characters per
 * byte, half of what the default encoding takes. Every text in a list entry
 * carries one, so the difference adds up in the page's payload. That form
 * only holds Latin-1; anything else falls back to the default encoding.
 */
function encodeLink(payload: object): string {
  try {
    return legacyStegaEncode(payload);
  } catch {
    return vercelStegaEncode(payload);
  }
}

/**
 * The hidden link with the entry id added, and the entry's field path when
 * the link names no field and points at the entry's owner (a `Text` entry's
 * link carries no field of its own). Empty when the link stays as it is.
 */
function rewriteLink(
  encoded: string,
  entryId: string,
  entryField: string,
  entryOwnerId: string | undefined,
): string {
  let payload: { href?: unknown; origin?: unknown } | undefined;
  try {
    payload = vercelStegaDecode(encoded) as typeof payload;
  } catch {
    return '';
  }
  if (typeof payload?.href !== 'string') return '';

  let url: URL;
  try {
    url = new URL(payload.href);
  } catch {
    return '';
  }
  if (url.searchParams.has(ENTRY_PARAM)) return '';

  url.searchParams.set(ENTRY_PARAM, entryId);
  const itemId = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  if (!url.searchParams.has('field') && entryField && itemId === entryOwnerId) {
    url.searchParams.set('field', entryField);
  }
  return encodeLink({ ...payload, href: url.toString() });
}

// A preview page renders the same content again on every unsaved change, so
// the same links come by each time. Decoding and encoding one costs far more
// than looking it up.
const MAX_REWRITTEN = 10_000;
const rewritten = new Map<string, string>();

/** Rewrites one string's edit link, or returns it unchanged. */
function annotate(value: string, ctx: Context): string {
  if (!ctx.entryId) return value;
  const { cleaned, encoded } = vercelStegaSplit(value);
  if (!encoded) return value;

  const entryField =
    ctx.entryField && TOP_LEVEL_ENTRY.test(ctx.entryField)
      ? ctx.entryField
      : '';
  const key = `${ctx.entryId}\n${entryField}\n${ctx.entryOwnerId ?? ''}\n${encoded}`;
  let link = rewritten.get(key);
  if (link === undefined) {
    link = rewriteLink(encoded, ctx.entryId, entryField, ctx.entryOwnerId);
    if (rewritten.size >= MAX_REWRITTEN) rewritten.clear();
    rewritten.set(key, link);
  }
  return link ? cleaned + link : value;
}

function walk(
  value: unknown,
  selections: QuerySelection[] | null,
  ctx: Context,
): unknown {
  if (typeof value === 'string') return annotate(value, ctx);

  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((element, index) => {
      const path = [...ctx.path, String(index)];
      const entryId = ctx.inAssets ? undefined : entryIdOf(element);
      const entry = entryId
        ? {
            entryId,
            entryField: ctx.ownerId ? path.join('.') : undefined,
            entryOwnerId: ctx.ownerId,
            inAssets: isObject(element) && element._id === undefined,
          }
        : {};
      const out = walk(element, selections, { ...ctx, ...entry, path });
      if (out !== element) changed = true;
      return out;
    });
    return changed ? next : value;
  }

  if (!isObject(value)) return value;

  const id = typeof value._id === 'string' ? value._id : undefined;
  const typename =
    typeof value.__typename === 'string' ? value.__typename : undefined;
  const fields =
    ctx.doc && selections ? collectFields(selections, typename, ctx.doc) : null;

  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const field = fields?.get(key);
    const name = field?.name ?? key;
    const out = walk(child, field?.selections ?? null, {
      ...ctx,
      ownerId: id ?? ctx.ownerId,
      path: id ? [name] : [...ctx.path, name],
    });
    if (out !== child) changed = true;
    next[key] = out;
  }
  return changed ? next : value;
}

// --- Moved entries ----------------------------------------------------------

/**
 * Where a list sits, seen from each item above it: the response path from
 * that item's object down to the list (`['content']`). Keyed by item `_id`,
 * the id an edit link names its item by.
 */
export type ListPaths = ReadonlyMap<string, readonly (string | number)[]>;

const DIGITS = /^\d+$/;

/**
 * The link's field path with the index of an entry of the list at `listPath`
 * set to `to`, or null when the path does not run through that list.
 *
 * Prepr joins the segments of a path with an `items` level and pads indices
 * (`content.items.002.items.heading`); the toolkit's own entry links are
 * compact (`content.2`). A path whose every other segment is `items` is read
 * as Prepr's form, the rest as compact, and the form and padding are kept.
 *
 * The path must have the list's shape, names and indices in the same places,
 * followed by an entry index. Names are not compared, as under a GraphQL
 * alias the response key differs from the API field name the link uses; nor
 * are the indices, which follow the editor's count and can differ from the
 * response's when the editor holds entries the page does not render.
 */
function movedField(
  field: string,
  listPath: readonly (string | number)[],
  to: number,
): string | null {
  const all = field.split('.');
  const prepr =
    all.length > 1 &&
    all.length % 2 === 1 &&
    all.every((segment, i) => i % 2 === 0 || segment === 'items');
  // A compact path through fields named `items` can look like Prepr's form,
  // so it is read compact when Prepr's reading does not fit the list.
  return (
    (prepr &&
      moveIndex(
        all.filter((_, i) => i % 2 === 0),
        listPath,
        to,
        '.items.',
      )) ||
    moveIndex(all, listPath, to, '.')
  );
}

function moveIndex(
  segments: string[],
  listPath: readonly (string | number)[],
  to: number,
  separator: string,
): string | null {
  if (segments.length <= listPath.length) return null;
  for (let i = 0; i < listPath.length; i++) {
    if (DIGITS.test(String(listPath[i])) !== DIGITS.test(segments[i]!)) {
      return null;
    }
  }
  const at = listPath.length;
  const index = segments[at]!;
  if (!DIGITS.test(index)) return null;
  const next = String(to).padStart(index.length, '0');
  if (next === index) return null;
  const moved = [...segments];
  moved[at] = next;
  return moved.join(separator);
}

/** Rewrites one hidden link for an entry at index `to`, or returns ''. */
function moveLink(encoded: string, listPaths: ListPaths, to: number): string {
  let payload: { href?: unknown; origin?: unknown } | undefined;
  try {
    payload = vercelStegaDecode(encoded) as typeof payload;
  } catch {
    return '';
  }
  if (typeof payload?.href !== 'string') return '';
  let url: URL;
  try {
    url = new URL(payload.href);
  } catch {
    return '';
  }
  // Only a link naming a path from an item above the list can run through
  // the entry; a linked item inside it names paths from itself.
  const itemId = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  const listPath = listPaths.get(itemId);
  const field = url.searchParams.get('field');
  if (!listPath || !field) return '';
  const moved = movedField(field, listPath, to);
  if (moved === null) return '';
  url.searchParams.set('field', moved);
  return encodeLink({ ...payload, href: url.toString() });
}

/**
 * `value` with `rewrite` applied to every string, sharing what is unchanged
 * and allocating only along a changed path. Objects whose `_id` is in `stop`
 * are left whole.
 */
function mapStrings(
  value: unknown,
  rewrite: (text: string) => string,
  stop: ListPaths,
): unknown {
  if (typeof value === 'string') return rewrite(value);
  if (Array.isArray(value)) {
    let next: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const out = mapStrings(value[i], rewrite, stop);
      if (out !== value[i]) (next ??= value.slice())[i] = out;
    }
    return next ?? value;
  }
  if (!isObject(value)) return value;
  if (typeof value._id === 'string' && stop.has(value._id)) return value;
  let next: Record<string, unknown> | null = null;
  for (const key of Object.keys(value)) {
    const out = mapStrings(value[key], rewrite, stop);
    if (out !== value[key]) (next ??= { ...value })[key] = out;
  }
  return next ?? value;
}

/**
 * Points the edit links inside the list entry at index `to` at that index.
 * Links name a field by its path from an item (`content.2.heading`), so
 * after an unsaved reorder every text in a moved entry, nested lists
 * included, would otherwise still send the editor to the slot the entry was
 * saved in: the editor scrolls there and focuses whatever sits in it now.
 *
 * `to` is the entry's index in the editor's order, and `listPaths` the path
 * to the list from each item above it. The index is read from each link
 * rather than tracked, so it holds however the entry was copied or rebuilt.
 * Costs one pass over the entry's text, like `annotateEditLinks`; decoding
 * and encoding a link happen once per link.
 * Links of a linked item inside the entry name paths from that item and stay
 * as they are, and so does another occurrence of an item above the list (a
 * reference back to the page), whose links name paths from that occurrence.
 * Returns `entry` itself when no link changed.
 */
export function moveEditLinks<T>(
  entry: T,
  listPaths: ListPaths,
  to: number,
): T {
  if (!listPaths.size) return entry;
  let scope: string | undefined;
  return mapStrings(
    entry,
    (text) => {
      const { cleaned, encoded } = vercelStegaSplit(text);
      if (!encoded) return text;
      scope ??= [...listPaths]
        .map(([id, path]) => `${id}=${path.join('.')}`)
        .join('\n');
      const key = `move\n${scope}\n${to}\n${encoded}`;
      let moved = rewritten.get(key);
      if (moved === undefined) {
        moved = moveLink(encoded, listPaths, to);
        if (rewritten.size >= MAX_REWRITTEN) rewritten.clear();
        rewritten.set(key, moved);
      }
      return moved ? cleaned + moved : text;
    },
    listPaths,
  ) as T;
}

/**
 * Adds the list entry each piece of text belongs to (a dynamic content
 * entry, a repeated component) to its hidden edit link, so the visual editor
 * can find the entry by id without `data-prepr-entry-id` on the page. A
 * `Text` entry's link, which names no field, also gets the entry's field
 * path, so `data-prepr-edit-target` is not needed to name it.
 *
 * Needs `_id` on the entries. Returns the result itself when nothing
 * changed. Pass the query to name fields by their API name under aliases.
 */
export function annotateEditLinks<T>(
  result: T,
  query?: QueryInput,
  operationName?: string,
): T {
  let doc: QueryDocument | null = null;
  if (query !== undefined) {
    try {
      doc = readQueryDocument(query, operationName);
    } catch {
      doc = null;
    }
  }
  return walk(result, doc?.operation ?? null, { doc, path: [] }) as T;
}
