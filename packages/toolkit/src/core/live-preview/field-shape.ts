/**
 * The editor sends every asset field as a list, also one that holds a single
 * asset, while the API returns such a field as one object. Where the page
 * already holds a value, its shape decides; an empty field (`null`) does not
 * say. The rest of the query result does: the same field on another object
 * of the same type, or else the same key on any object.
 */

/** Whether a field holds a list or a single object. */
export type FieldShape = 'list' | 'single';

/** The shape `key` holds on objects of `typename`, if the result shows it. */
export type FieldShapeOf = (
  typename: string | null,
  key: string,
) => FieldShape | undefined;

// What the values seen at one key were: arrays, objects, or both.
type Seen = { list: boolean; single: boolean };

interface ShapeIndex {
  byType: Map<string, Map<string, Seen>>;
  byKey: Map<string, Seen>;
}

const cache = new WeakMap<object, ShapeIndex>();

function note(map: Map<string, Seen>, key: string, isList: boolean): void {
  let seen = map.get(key);
  if (!seen) map.set(key, (seen = { list: false, single: false }));
  if (isList) seen.list = true;
  else seen.single = true;
}

function indexShapes(result: object): ShapeIndex {
  const index: ShapeIndex = { byType: new Map(), byKey: new Map() };
  const visited = new WeakSet<object>();
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const record = node as Record<string, unknown>;
    const type =
      typeof record.__typename === 'string' ? record.__typename : null;
    for (const [key, value] of Object.entries(record)) {
      if (value !== null && typeof value === 'object') {
        const isList = Array.isArray(value);
        // An empty list says the field is a list; it says nothing about
        // the key on other types.
        if (!isList || value.length) note(index.byKey, key, isList);
        if (type) {
          let keys = index.byType.get(type);
          if (!keys) index.byType.set(type, (keys = new Map()));
          note(keys, key, isList);
        }
      }
      walk(value);
    }
  };
  walk(result);
  return index;
}

const decided = (seen: Seen | undefined): FieldShape | undefined =>
  seen && seen.list !== seen.single
    ? seen.list
      ? 'list'
      : 'single'
    : undefined;

/**
 * Looks up a field's shape in `result`: the same type first, then the same
 * key on any type. Undefined when the result shows neither, or shows both.
 */
export function fieldShapesIn(result: unknown): FieldShapeOf {
  return (typename, key) => {
    if (result === null || typeof result !== 'object') return undefined;
    let index = cache.get(result);
    if (!index) cache.set(result, (index = indexShapes(result)));
    const ofType = typename ? index.byType.get(typename)?.get(key) : undefined;
    if (ofType) return decided(ofType);
    return decided(index.byKey.get(key));
  };
}

/**
 * `value` in the shape the field holds: the first entry of a list for a
 * single field (null for an empty list), a lone object wrapped for a list
 * field. Unchanged when the shape is unknown.
 */
export function toFieldShape(
  value: unknown,
  shape: FieldShape | undefined,
): unknown {
  if (shape === 'single' && Array.isArray(value)) return value[0] ?? null;
  if (shape === 'list' && value !== null && typeof value === 'object') {
    return Array.isArray(value) ? value : [value];
  }
  return value;
}
