import { describe, expect, it } from 'vitest';

import { createLiveStore } from './live-store';
import { applyPatchLog } from './normalize-query';

/**
 * The client store and a server render given the same log must show the
 * same page: a mismatch flickers on hydration or shows stale text.
 */
describe('createLiveStore matches applyPatchLog', () => {
  it('does not throw on a change to an item a structured push removed', () => {
    const data = () => ({
      page: {
        _id: 'p',
        authors: [{ _id: 'a', photo: { _id: 'ph', caption: 'c' } }],
      },
    });
    const store = createLiveStore();
    const reg = store.register(data());
    store.pushPatch('p', 'authors', []);
    expect(() => store.pushPatch('ph', 'caption', 'd')).not.toThrow();
    expect(reg.getSnapshot()).toEqual({ page: { _id: 'p', authors: [] } });

    // A registration made while that log is pending replays it.
    let late: unknown;
    expect(() => {
      late = store.register(data()).getSnapshot();
    }).not.toThrow();
    expect(late).toEqual({ page: { _id: 'p', authors: [] } });

    const query =
      'query { page { _id authors { _id photo { _id caption } } } }';
    expect(applyPatchLog(query, data(), store.getLog())).toEqual(late);
  });

  it('updates an entry that a structured push added', () => {
    const data = { page: { _id: 'p', refs: [{ _id: 'r1', title: 'a' }] } };
    const store = createLiveStore();
    const reg = store.register(data);
    store.pushPatch('p', 'refs', [
      { _id: 'r1', title: 'a' },
      { _id: 'r2', title: 'b' },
    ]);
    store.pushPatch('r2', 'title', 'B!');

    const expected = {
      page: {
        _id: 'p',
        refs: [
          { _id: 'r1', title: 'a' },
          { _id: 'r2', title: 'B!' },
        ],
      },
    };
    expect(reg.getSnapshot()).toEqual(expected);
    expect(store.register(data).getSnapshot()).toEqual(expected);
    const query = 'query { page { _id refs { _id title } } }';
    expect(applyPatchLog(query, data, store.getLog())).toEqual(expected);
  });

  it('updates every place a shared object appears', () => {
    const shared = { _id: 'x', title: 'old', child: { _id: 'c', label: 'l' } };
    const store = createLiveStore();
    const reg = store.register({ a: shared, b: shared });
    store.pushPatch('x', 'title', 'new');
    store.pushPatch('c', 'label', 'L');

    const expected = {
      _id: 'x',
      title: 'new',
      child: { _id: 'c', label: 'L' },
    };
    expect(reg.getSnapshot()).toEqual({ a: expected, b: expected });
  });

  it('applies a list change to the snake_case field of the editor API id', () => {
    const data = {
      page: {
        _id: 'p',
        __typename: 'Page',
        content_blocks: [
          { _id: 'e1', __typename: 'Text', body: 'one' },
          { _id: 'e2', __typename: 'Text', body: 'two' },
        ],
      },
    };
    const store = createLiveStore();
    const reg = store.register(data);
    store.pushList('p', 'contentBlocks', [{ _id: 'e2' }, { _id: 'e1' }]);

    const snapshot = reg.getSnapshot() as typeof data;
    expect(snapshot.page.content_blocks.map((e) => e._id)).toEqual([
      'e2',
      'e1',
    ]);
    const query =
      'query { page { _id __typename content_blocks { ... on Text { _id __typename body } } } }';
    expect(applyPatchLog(query, data, store.getLog())).toEqual(snapshot);
  });

  it('skips the editor `items` segment a field path holds', () => {
    const data = {
      page: {
        _id: 'p',
        __typename: 'Page',
        hero: { __typename: 'Hero', title: 'old' },
      },
    };
    const store = createLiveStore();
    const reg = store.register(data);
    store.pushPatch('p', 'hero.items.title', 'new');

    const snapshot = reg.getSnapshot() as typeof data;
    expect(snapshot.page.hero.title).toBe('new');
    const query = 'query { page { _id __typename hero { __typename title } } }';
    expect(applyPatchLog(query, data, store.getLog())).toEqual(snapshot);
  });

  it('skips `items` on a list in a field path', () => {
    const data = {
      page: { _id: 'p', cards: [{ title: 'a' }, { title: 'b' }] },
    };
    const store = createLiveStore();
    const reg = store.register(data);
    store.pushPatch('p', 'cards.items.1.title', 'B');

    const snapshot = reg.getSnapshot() as typeof data;
    expect(snapshot.page.cards[1].title).toBe('B');
    const query = 'query { page { _id cards { title } } }';
    expect(applyPatchLog(query, data, store.getLog())).toEqual(snapshot);
  });

  it('writes a field named `items` when the data holds one', () => {
    const data = { page: { _id: 'p', items: 'old' } };
    const store = createLiveStore();
    const reg = store.register(data);
    store.pushPatch('p', 'items', 'new');
    expect(reg.getSnapshot()).toEqual({ page: { _id: 'p', items: 'new' } });
  });
});
