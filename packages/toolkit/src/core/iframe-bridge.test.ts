import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createIframeBridge } from './iframe-bridge';
import { createToolbarStore } from './store';

/** Deliver a message event as if it came from `origin`. */
function postFrom(origin: string, data: unknown): void {
  window.dispatchEvent(
    new MessageEvent('message', { data, origin, source: window.parent }),
  );
}

const EDITOR = 'https://editor.prepr.io';
const ATTACKER = 'https://evil.example.com';

describe('createIframeBridge — editor origin validation', () => {
  let bridge: ReturnType<typeof createIframeBridge>;
  let store: ReturnType<typeof createToolbarStore>;

  beforeEach(() => {
    store = createToolbarStore();
    bridge = createIframeBridge(store);
    bridge.start();
  });

  afterEach(() => {
    bridge.stop();
  });

  it('accepts the handshake from an allowlisted editor origin', () => {
    postFrom(EDITOR, { event: 'prepr:initVE', editMode: true });

    expect(store.get().previewMode).toBe(true);
    expect(store.get().editMode).toBe(true);
  });

  it('ignores the handshake from a non-allowlisted origin', () => {
    postFrom(ATTACKER, { event: 'prepr:initVE', editMode: true });

    expect(store.get().previewMode).toBe(false);
  });

  it('does not let an attacker win the race and become the trusted parent', () => {
    // Attacker posts first, before the real editor.
    postFrom(ATTACKER, { event: 'prepr:initVE', editMode: true });
    expect(store.get().previewMode).toBe(false);

    // The genuine editor still completes the handshake afterwards.
    postFrom(EDITOR, { event: 'prepr:initVE', editMode: true });
    expect(store.get().previewMode).toBe(true);
  });

  it('accepts any single-label tenant subdomain', () => {
    for (const tenant of [
      'https://acme.prepr.io',
      'https://editor.prepr.io',
      'https://app.prepr.io',
      'https://customer-with-dashes.prepr.io',
    ]) {
      const s = createToolbarStore();
      const b = createIframeBridge(s);
      b.start();
      postFrom(tenant, { event: 'prepr:initVE' });
      expect(s.get().previewMode, `${tenant} must be trusted`).toBe(true);
      b.stop();
    }
  });

  it('accepts a tenant editor in a Prepr pull-request environment', () => {
    for (const tenant of [
      'https://acme.pr-10056.prepr.dev',
      'https://marketing-site-prepr-bv.pr-1.prepr.dev',
    ]) {
      const s = createToolbarStore();
      const b = createIframeBridge(s);
      b.start();
      postFrom(tenant, { event: 'prepr:initVE' });
      expect(s.get().previewMode, `${tenant} must be trusted`).toBe(true);
      b.stop();
    }
  });

  it('rejects prepr.dev origins outside the pull-request shape', () => {
    for (const near of [
      'https://prepr.dev',
      'https://acme.prepr.dev',
      'https://pr-10056.prepr.dev',
      'https://acme.pr-.prepr.dev',
      'https://acme.pr-12a.prepr.dev',
      'https://acme.staging.prepr.dev',
      'https://a.b.pr-10056.prepr.dev',
      'https://acme.pr-10056.prepr.dev.attacker.com',
      'http://acme.pr-10056.prepr.dev',
      'https://acme.pr-10056.prepr.dev:8443',
    ]) {
      const s = createToolbarStore();
      const b = createIframeBridge(s);
      b.start();
      postFrom(near, { event: 'prepr:initVE' });
      expect(s.get().previewMode, `${near} must not be trusted`).toBe(false);
      b.stop();
    }
  });

  it('rejects lookalike and nested origins', () => {
    for (const near of [
      // Suffix-match traps: all of these pass a naive endsWith/includes check.
      'https://editor.prepr.io.attacker.com',
      'https://evil-prepr.io',
      'https://preprio.io',
      'https://attacker.com/?x=https://acme.prepr.io',
      // The apex itself is not a tenant.
      'https://prepr.io',
      // Nested hosts — asset/CDN subdomains must never drive the toolbar.
      'https://foo.stream.prepr.io',
      'https://cdn.tracking.prepr.io',
      // Wrong scheme / non-default port.
      'http://acme.prepr.io',
      'https://acme.prepr.io:8080',
      // Opaque origin from a sandboxed frame.
      'null',
    ]) {
      const s = createToolbarStore();
      const b = createIframeBridge(s);
      b.start();
      postFrom(near, { event: 'prepr:initVE' });
      expect(s.get().previewMode, `${near} must not be trusted`).toBe(false);
      b.stop();
    }
  });

  it('an explicit allowlist replaces the wildcard entirely', () => {
    const s = createToolbarStore();
    const b = createIframeBridge(s, {
      allowedEditorOrigins: ['https://editor.internal'],
    });
    b.start();

    // A tenant origin that the wildcard would accept is now rejected.
    postFrom(EDITOR, { event: 'prepr:initVE' });
    expect(s.get().previewMode).toBe(false);

    postFrom('https://editor.internal', { event: 'prepr:initVE' });
    expect(s.get().previewMode).toBe(true);
    b.stop();
  });

  it("accepts any editor origin, local http included, when the allowlist is ['*']", () => {
    const s = createToolbarStore();
    const b = createIframeBridge(s, { allowedEditorOrigins: ['*'] });
    b.start();

    postFrom('http://acme.localhost:8000', { event: 'prepr:initVE' });
    expect(s.get().previewMode).toBe(true);
    b.stop();
  });

  it("still rejects an opaque 'null' origin under ['*']", () => {
    const s = createToolbarStore();
    const b = createIframeBridge(s, { allowedEditorOrigins: ['*'] });
    b.start();

    // A sandboxed frame reports origin "null", which postMessage cannot
    // target — trusting it would make every outbound event throw.
    postFrom('null', { event: 'prepr:initVE' });
    expect(s.get().previewMode).toBe(false);
    b.stop();
  });

  // The deliberate split: `features.editMode` gates the site's own
  // click-to-edit, not the CMS driving its own preview iframe.
  it('still activates edit mode when the site disabled its own edit mode', () => {
    const s = createToolbarStore({
      features: { segments: true, abTesting: true, editMode: false },
    });
    const b = createIframeBridge(s);
    b.start();

    postFrom(EDITOR, { event: 'prepr:initVE', editMode: true });

    expect(s.get().previewMode).toBe(true);
    expect(s.get().editMode).toBe(true);
    b.stop();
  });

  it('does not reply to scroll requests from an untrusted origin', () => {
    const spy = vi.spyOn(window.parent, 'postMessage');
    postFrom(ATTACKER, { event: 'prepr:getScrollPosition' });

    expect(
      spy.mock.calls.some(
        ([msg]) => (msg as { event?: string })?.event === 'getScrollPosition',
      ),
    ).toBe(false);
    spy.mockRestore();
  });
});

describe('createIframeBridge — prepr:scrollToField', () => {
  const FIELD = 'sections.items.000.items.value';

  it('forwards the requested field and content item to the handler', () => {
    const onScrollToField = vi.fn();
    const bridge = createIframeBridge(null, { onScrollToField });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(EDITOR, {
      event: 'prepr:scrollToField',
      field: FIELD,
      id: 'item-1',
    });

    expect(onScrollToField).toHaveBeenCalledWith({
      field: FIELD,
      id: 'item-1',
    });
    bridge.stop();
  });

  it('forwards the id-based path and drops a non-string one', () => {
    const onScrollToField = vi.fn();
    const bridge = createIframeBridge(null, { onScrollToField });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(EDITOR, {
      event: 'prepr:scrollToField',
      field: FIELD,
      fieldById: 'sections.items.new-1.items.value',
    });
    postFrom(EDITOR, {
      event: 'prepr:scrollToField',
      field: FIELD,
      fieldById: { nope: true },
    });

    expect(onScrollToField).toHaveBeenNthCalledWith(1, {
      field: FIELD,
      fieldById: 'sections.items.new-1.items.value',
    });
    expect(onScrollToField).toHaveBeenNthCalledWith(2, { field: FIELD });
    bridge.stop();
  });

  it('forwards an integer block and drops any other block value', () => {
    const onScrollToField = vi.fn();
    const bridge = createIframeBridge(null, { onScrollToField });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(EDITOR, {
      event: 'prepr:scrollToField',
      field: 'content.3',
      block: 2,
    });
    postFrom(EDITOR, {
      event: 'prepr:scrollToField',
      field: 'content.3',
      block: '2',
    });

    expect(onScrollToField).toHaveBeenNthCalledWith(1, {
      field: 'content.3',
      id: undefined,
      block: 2,
    });
    expect(onScrollToField.mock.calls[1][0].block).toBeUndefined();
    bridge.stop();
  });

  it('ignores the request from an untrusted origin', () => {
    const onScrollToField = vi.fn();
    const bridge = createIframeBridge(null, { onScrollToField });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(ATTACKER, { event: 'prepr:scrollToField', field: FIELD });

    expect(onScrollToField).not.toHaveBeenCalled();
    bridge.stop();
  });

  it('ignores the request before the editor handshake completes', () => {
    const onScrollToField = vi.fn();
    const bridge = createIframeBridge(null, { onScrollToField });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:scrollToField', field: FIELD });

    expect(onScrollToField).not.toHaveBeenCalled();
    bridge.stop();
  });

  it('ignores a request whose field is missing or not a string', () => {
    const onScrollToField = vi.fn();
    const bridge = createIframeBridge(null, { onScrollToField });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(EDITOR, { event: 'prepr:scrollToField' });
    postFrom(EDITOR, { event: 'prepr:scrollToField', field: 42 });
    postFrom(EDITOR, { event: 'prepr:scrollToField', field: FIELD, id: 42 });

    expect(onScrollToField).not.toHaveBeenCalled();
    bridge.stop();
  });

  it('survives a handler that throws, so one bad scroll cannot break the bridge', () => {
    const onScrollToField = vi.fn(() => {
      throw new Error('boom');
    });
    const bridge = createIframeBridge(null, { onScrollToField });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:initVE' });
    expect(() =>
      postFrom(EDITOR, { event: 'prepr:scrollToField', field: FIELD }),
    ).not.toThrow();

    expect(onScrollToField).toHaveBeenCalled();
    bridge.stop();
  });
});

describe('createIframeBridge — loaded payload', () => {
  /** Capture the same-window `prepr_preview_bar` events `start()` fans out. */
  function captureLoaded(store: ReturnType<typeof createToolbarStore> | null) {
    const seen: Array<Record<string, unknown>> = [];
    const onEvent = (e: Event): void => {
      seen.push((e as CustomEvent).detail as Record<string, unknown>);
    };
    window.addEventListener('prepr_preview_bar', onEvent);
    const bridge = createIframeBridge(store);
    bridge.start();
    bridge.stop();
    window.removeEventListener('prepr_preview_bar', onEvent);
    return seen.find((m) => m.event === 'loaded');
  }

  it('reports the resolved feature flags so the editor can hide disabled UI', () => {
    const store = createToolbarStore({
      features: { segments: false, abTesting: true, editMode: false },
    });

    expect(captureLoaded(store)).toMatchObject({
      event: 'loaded',
      features: { segments: false, abTesting: true, editMode: false },
    });
  });

  it('defaults to every feature enabled', () => {
    expect(captureLoaded(createToolbarStore())).toMatchObject({
      features: { segments: true, abTesting: true, editMode: true },
    });
  });

  it('omits the flags entirely when there is no store', () => {
    const loaded = captureLoaded(null);

    expect(loaded).toBeDefined();
    expect(loaded).not.toHaveProperty('features');
  });
});

describe('createIframeBridge — handshake item id', () => {
  it('passes the content item open in the editor to the handshake handler', () => {
    const onHandshake = vi.fn();
    const bridge = createIframeBridge(null, { onHandshake });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:initVE', itemId: 'item-1' });

    expect(onHandshake).toHaveBeenCalledWith({ itemId: 'item-1' });
    bridge.stop();
  });

  it('reports no item for an editor that sends none or sends a non-string', () => {
    for (const itemId of [undefined, '', 42, { id: 'x' }]) {
      const onHandshake = vi.fn();
      const bridge = createIframeBridge(null, { onHandshake });
      bridge.start();
      postFrom(EDITOR, { event: 'prepr:initVE', itemId });
      expect(onHandshake).toHaveBeenCalledWith({});
      bridge.stop();
    }
  });

  it('ignores the item id from an untrusted origin', () => {
    const onHandshake = vi.fn();
    const bridge = createIframeBridge(null, { onHandshake });
    bridge.start();

    postFrom(ATTACKER, { event: 'prepr:initVE', itemId: 'item-1' });

    expect(onHandshake).not.toHaveBeenCalled();
    bridge.stop();
  });

  it('survives a handshake handler that throws', () => {
    const store = createToolbarStore();
    const onScrollToField = vi.fn();
    const bridge = createIframeBridge(store, {
      onScrollToField,
      onHandshake: () => {
        throw new Error('boom');
      },
    });
    bridge.start();

    postFrom(EDITOR, { event: 'prepr:initVE', itemId: 'item-1' });
    postFrom(EDITOR, { event: 'prepr:scrollToField', field: 'title' });

    expect(store.get().editMode).toBe(true);
    expect(onScrollToField).toHaveBeenCalled();
    bridge.stop();
  });
});

describe('createIframeBridge — editor interface language', () => {
  it('passes a supported uiLocale to the handshake handler', () => {
    for (const uiLocale of ['en', 'nl', 'fr', 'de']) {
      const onHandshake = vi.fn();
      const bridge = createIframeBridge(null, { onHandshake });
      bridge.start();
      postFrom(EDITOR, { event: 'prepr:initVE', uiLocale });
      expect(onHandshake).toHaveBeenCalledWith({ uiLocale });
      bridge.stop();
    }
  });

  it('drops a uiLocale the toolkit has no translations for', () => {
    for (const uiLocale of ['es', 'EN', 'en-GB', '', 42, null, { en: true }]) {
      const onHandshake = vi.fn();
      const bridge = createIframeBridge(null, { onHandshake });
      bridge.start();
      postFrom(EDITOR, { event: 'prepr:initVE', itemId: 'item-1', uiLocale });
      expect(onHandshake).toHaveBeenCalledWith({ itemId: 'item-1' });
      bridge.stop();
    }
  });
});

describe('createIframeBridge — references', () => {
  it('passes the editor reference list on the handshake, dropping malformed entries', () => {
    const onHandshake = vi.fn();
    const bridge = createIframeBridge(null, { onHandshake });
    bridge.start();
    postFrom(EDITOR, {
      event: 'prepr:initVE',
      itemId: 'post-1',
      referencedIds: [{ id: 'person-1', field: 'author' }, { id: 7 }, null],
    });
    expect(onHandshake).toHaveBeenCalledWith({
      itemId: 'post-1',
      referencedIds: [{ id: 'person-1', field: 'author' }],
    });
    bridge.stop();
  });

  it('forwards prepr:references from the editor origin only', () => {
    const onReferences = vi.fn();
    const bridge = createIframeBridge(null, { onReferences });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(ATTACKER, {
      event: 'prepr:references',
      referencedIds: [{ id: 'x', field: 'y' }],
    });
    postFrom(EDITOR, {
      event: 'prepr:references',
      referencedIds: [{ id: 'person-1', field: 'author' }],
    });
    expect(onReferences).toHaveBeenCalledTimes(1);
    expect(onReferences).toHaveBeenCalledWith(
      [{ id: 'person-1', field: 'author' }],
      undefined,
    );
    bridge.stop();
  });
});

describe('createIframeBridge — prepr:itemChanged', () => {
  it('reports a save from the editor origin only', () => {
    const onItemChanged = vi.fn();
    const bridge = createIframeBridge(null, { onItemChanged });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(ATTACKER, { event: 'prepr:itemChanged', itemId: 'x' });
    postFrom(EDITOR, { event: 'prepr:itemChanged', itemId: 42 });
    postFrom(EDITOR, { event: 'prepr:itemChanged', itemId: 'item-1' });
    expect(onItemChanged).toHaveBeenCalledTimes(1);
    expect(onItemChanged).toHaveBeenCalledWith('item-1');
    bridge.stop();
  });
});

describe('createIframeBridge — assets', () => {
  const asset = { key: 'https://a.io/id1/{format}/f.jpg', field: 'image' };

  it('passes the asset list on the handshake and on prepr:references', () => {
    const onHandshake = vi.fn();
    const onAssets = vi.fn();
    const bridge = createIframeBridge(null, { onHandshake, onAssets });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:initVE', assets: [asset] });
    expect(onHandshake).toHaveBeenCalledWith({ assets: [asset] });
    postFrom(EDITOR, {
      event: 'prepr:references',
      assets: [{ ...asset, entryId: 'a-1' }],
    });
    expect(onAssets).toHaveBeenCalledWith([{ ...asset, entryId: 'a-1' }]);
    bridge.stop();
  });

  it('keeps working for editors that send no asset list', () => {
    const onHandshake = vi.fn();
    const onAssets = vi.fn();
    const onReferences = vi.fn();
    const bridge = createIframeBridge(null, {
      onHandshake,
      onAssets,
      onReferences,
    });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:initVE', itemId: 'post-1' });
    postFrom(EDITOR, { event: 'prepr:references', referencedIds: [] });
    expect(onHandshake).toHaveBeenCalledWith({ itemId: 'post-1' });
    expect(onAssets).not.toHaveBeenCalled();
    expect(onReferences).toHaveBeenCalledTimes(1);
    bridge.stop();
  });

  it('drops hostile asset entries and bounds the list', () => {
    const onHandshake = vi.fn();
    const bridge = createIframeBridge(null, { onHandshake });
    bridge.start();
    const polluted = JSON.parse(
      '{"key":"https://a.io/id2/{format}/g.jpg","field":"x","__proto__":{"evil":1}}',
    );
    postFrom(EDITOR, {
      event: 'prepr:initVE',
      assets: [
        null,
        7,
        'https://a.io/id1/f.jpg',
        { key: 1, field: 'image' },
        { key: asset.key, field: { toString: () => 'image' } },
        { key: 'x'.repeat(3000), field: 'image' },
        { key: asset.key, field: '' },
        { ...asset, entryId: 42 },
        polluted,
        ...Array.from({ length: 600 }, () => asset),
      ],
    });
    const { assets } = onHandshake.mock.calls[0][0];
    expect(assets).toHaveLength(500 - 7);
    expect(assets[0]).toEqual(asset);
    expect(assets[1]).toEqual({ key: polluted.key, field: 'x' });
    expect(({} as Record<string, unknown>).evil).toBeUndefined();
    bridge.stop();
  });

  it('ignores a non-array asset list and asset lists from other origins', () => {
    const onHandshake = vi.fn();
    const onAssets = vi.fn();
    const bridge = createIframeBridge(null, { onHandshake, onAssets });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:initVE', assets: { 0: asset } });
    expect(onHandshake).toHaveBeenCalledWith({});
    postFrom(ATTACKER, { event: 'prepr:references', assets: [asset] });
    expect(onAssets).not.toHaveBeenCalled();
    bridge.stop();
  });

  it('survives an assets handler that throws', () => {
    const onAssets = vi.fn(() => {
      throw new Error('boom');
    });
    const onReferences = vi.fn();
    const bridge = createIframeBridge(null, { onAssets, onReferences });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(EDITOR, {
      event: 'prepr:references',
      referencedIds: [],
      assets: [asset],
    });
    expect(onReferences).toHaveBeenCalledTimes(1);
    bridge.stop();
  });
});

describe('createIframeBridge — navigation guard', () => {
  it('passes the opt-in through the handshake only when it is exactly true', () => {
    const onHandshake = vi.fn();
    const bridge = createIframeBridge(null, { onHandshake });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:initVE', navigationGuard: true });
    expect(onHandshake).toHaveBeenCalledWith({ navigationGuard: true });
    bridge.stop();

    const other = vi.fn();
    const second = createIframeBridge(null, { onHandshake: other });
    second.start();
    postFrom(EDITOR, { event: 'prepr:initVE', navigationGuard: 'yes' });
    expect(other).toHaveBeenCalledWith({});
    second.stop();
  });

  it('forwards prepr:allowNavigation from the editor', () => {
    const onAllowNavigation = vi.fn();
    const bridge = createIframeBridge(null, { onAllowNavigation });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(EDITOR, {
      event: 'prepr:allowNavigation',
      href: 'https://site.example/pricing',
    });
    expect(onAllowNavigation).toHaveBeenCalledWith(
      'https://site.example/pricing',
    );
    bridge.stop();
  });

  it('ignores prepr:allowNavigation from another origin, before the handshake, or without a string href', () => {
    const onAllowNavigation = vi.fn();
    const bridge = createIframeBridge(null, { onAllowNavigation });
    bridge.start();
    postFrom(EDITOR, { event: 'prepr:allowNavigation', href: '/a' });
    postFrom(EDITOR, { event: 'prepr:initVE' });
    postFrom(ATTACKER, { event: 'prepr:allowNavigation', href: '/b' });
    postFrom(EDITOR, { event: 'prepr:allowNavigation', href: 42 });
    postFrom(EDITOR, { event: 'prepr:allowNavigation', href: '' });
    postFrom(EDITOR, {
      event: 'prepr:allowNavigation',
      href: `/${'x'.repeat(9000)}`,
    });
    expect(onAllowNavigation).not.toHaveBeenCalled();
    bridge.stop();
  });

  it('ignores an allowed origin that is not the framing window', () => {
    const store = createToolbarStore();
    const bridge = createIframeBridge(store);
    bridge.start();

    // A popup or sibling frame on an allowed origin: right origin, wrong window.
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { event: 'prepr:initVE', editMode: true },
        origin: EDITOR,
        source: {} as MessageEventSource,
      }),
    );

    expect(store.get().previewMode).toBe(false);
    bridge.stop();
  });
});
