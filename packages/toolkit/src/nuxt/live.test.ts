import {
  vercelStegaCombine,
  vercelStegaDecode,
  vercelStegaSplit,
} from '@vercel/stega';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, watchEffect } from 'vue';

import { resetForTests } from '../core/live-preview/test-reset';
import { useNormalizedQuery } from './live';

const QUERY = '{ Post { _id title } }';

function post(data: unknown, origin = 'https://editor.prepr.io'): void {
  window.dispatchEvent(
    new MessageEvent('message', { data, origin, source: window.parent }),
  );
}

describe('useNormalizedQuery', () => {
  beforeEach(() => resetForTests());
  afterEach(() => vi.unstubAllGlobals());

  it('passes data through outside the editor iframe', () => {
    const data = ref({ Post: { _id: 'p', title: 'Old' } });
    const page = useNormalizedQuery(QUERY, data);
    expect(page.value).toBe(data.value);
  });

  it("shows the editor's unsaved changes while they type", async () => {
    vi.stubGlobal('top', {} as Window);
    const data = ref({ Post: { _id: 'p', title: 'Old' } });
    const scope = effectScope();
    const page = scope.run(() =>
      useNormalizedQuery(QUERY, data, { enabled: true }),
    )!;
    expect(page.value.Post.title).toBe('Old');
    await vi.dynamicImportSettled();

    post({ event: 'prepr:initVE' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'p',
      field: 'title',
      value: 'New',
    });
    await nextTick();
    expect(page.value.Post.title).toBe('New');
    scope.stop();
  });

  it('keeps showing the saved changes until the refetched data arrives', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('top', {} as Window);
    const data = ref({ Post: { _id: 'p', title: 'Old' } });
    const onSave = vi.fn();
    const scope = effectScope();
    const titles: string[] = [];
    const page = scope.run(() => {
      const result = useNormalizedQuery(QUERY, data, {
        enabled: true,
        onSave,
      });
      watchEffect(() => titles.push(result.value.Post.title), {
        flush: 'sync',
      });
      return result;
    })!;
    await vi.dynamicImportSettled();

    post({ event: 'prepr:initVE' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'p',
      field: 'title',
      value: 'New',
    });
    post({ event: 'prepr:itemChanged', itemId: 'p' });
    await vi.advanceTimersByTimeAsync(200);

    expect(onSave).toHaveBeenCalledTimes(1);
    // Never back to the pre-save content in between.
    expect(titles[0]).toBe('Old');
    expect(titles.slice(1)).not.toContain('Old');
    expect(page.value.Post.title).toBe('New');

    // `refresh` resolves with the saved content.
    data.value = { Post: { _id: 'p', title: 'Saved' } };
    expect(page.value.Post.title).toBe('Saved');
    scope.stop();
    vi.useRealTimers();
  });

  it('keeps the last changes after a save without onSave', async () => {
    vi.stubGlobal('top', {} as Window);
    const data = ref({ Post: { _id: 'p', title: 'Old' } });
    const scope = effectScope();
    const page = scope.run(() =>
      useNormalizedQuery(QUERY, data, { enabled: true }),
    )!;
    await vi.dynamicImportSettled();

    post({ event: 'prepr:initVE' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'p',
      field: 'title',
      value: 'New',
    });
    expect(page.value.Post.title).toBe('New');
    post({ event: 'prepr:itemChanged', itemId: 'p' });
    expect(page.value.Post.title).toBe('New');
    scope.stop();
  });

  it('applies changes typed after a save on top of the saved ones', async () => {
    vi.stubGlobal('top', {} as Window);
    const data = ref({ Post: { _id: 'p', title: 'Old', intro: 'Old intro' } });
    const scope = effectScope();
    const page = scope.run(() =>
      useNormalizedQuery('{ Post { _id title intro } }', data, {
        enabled: true,
      }),
    )!;
    await vi.dynamicImportSettled();

    post({ event: 'prepr:initVE' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'p',
      field: 'title',
      value: 'New',
    });
    expect(page.value.Post.title).toBe('New');
    post({ event: 'prepr:itemChanged', itemId: 'p' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'p',
      field: 'intro',
      value: 'New intro',
    });
    expect(page.value.Post).toEqual({
      _id: 'p',
      title: 'New',
      intro: 'New intro',
    });
    scope.stop();
  });

  it('uses the named operation of a document that holds several', async () => {
    vi.stubGlobal('top', {} as Window);
    const document =
      'query List { Posts { _id } } query Detail { Post { _id heading: title } }';
    const data = ref({ Post: { _id: 'p', heading: 'Old' } });
    const scope = effectScope();
    const page = scope.run(() =>
      useNormalizedQuery(document, data, {
        enabled: true,
        operationName: 'Detail',
      }),
    )!;
    await vi.dynamicImportSettled();

    post({ event: 'prepr:initVE' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'p',
      field: 'title',
      value: 'New',
    });
    await nextTick();

    expect(page.value.Post.heading).toBe('New');
    scope.stop();
  });

  it('takes no changes inside an iframe unless enabled', async () => {
    vi.stubGlobal('top', {} as Window);
    const data = ref({ Post: { _id: 'p', title: 'Old' } });
    const scope = effectScope();
    const page = scope.run(() => useNormalizedQuery(QUERY, data))!;
    post({ event: 'prepr:initVE' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'p',
      field: 'title',
      value: 'New',
    });
    await nextTick();
    expect(page.value).toBe(data.value);
    scope.stop();
  });

  it('calls onSave when the editor saves', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('top', {} as Window);
    const onSave = vi.fn();
    const scope = effectScope();
    scope.run(() =>
      useNormalizedQuery(QUERY, ref({}), { enabled: true, onSave }),
    );
    await vi.dynamicImportSettled();
    post({ event: 'prepr:initVE' });
    post({ event: 'prepr:itemChanged', itemId: 'p' });
    await vi.advanceTimersByTimeAsync(200);
    expect(onSave).toHaveBeenCalledTimes(1);
    scope.stop();
    vi.useRealTimers();
  });
  it('adds list entry ids to edit links when enabled, in and out of the iframe', () => {
    const page = useNormalizedQuery(QUERY, ref(STEGA_PAGE), { enabled: true });
    expect(entryOf(page.value.Page.content[0].body)).toBe('text-1');
    const plain = ref(STEGA_PAGE);
    expect(useNormalizedQuery(QUERY, plain).value).toBe(plain.value);
  });
});

const STEGA_PAGE = {
  Page: {
    _id: 'page-1',
    content: [
      {
        _id: 'text-1',
        body: vercelStegaCombine(
          'Hi',
          {
            origin: 'prepr.io',
            href: 'https://acme.prepr.io/content/edit/page-1?locale=en-US',
          },
          false,
        ),
      },
    ],
  },
};

function entryOf(value: string): string | null {
  const { href } = vercelStegaDecode(vercelStegaSplit(value).encoded) as {
    href: string;
  };
  return new URL(href).searchParams.get('entry');
}
