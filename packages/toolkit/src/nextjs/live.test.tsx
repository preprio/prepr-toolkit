/** @jsxImportSource react */
// The package-wide jsxImportSource is preact (toolbar UI); this file renders
// with react-dom, so it opts back into React's jsx-runtime.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetForTests } from '../core/live-preview/test-reset';
import { initLivePreview, PreprRefresh, useLive } from './live';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { syncPreprLiveLog } = vi.hoisted(() => ({
  syncPreprLiveLog: vi.fn(
    async (_log: unknown, _options?: unknown): Promise<boolean> => true,
  ),
}));
vi.mock('./live-action', () => ({ syncPreprLiveLog }));

const REVISION = { revision: expect.stringMatching(/^[0-9a-f]{32}$/) };

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
  usePathname: () => '/',
}));

/** Pretend we're framed: `window.self !== window.top`. */
function stubFramed(): void {
  vi.stubGlobal('top', {} as Window);
}

function post(data: unknown, origin = 'https://editor.prepr.io'): void {
  window.dispatchEvent(
    new MessageEvent('message', { data, origin, source: window.parent }),
  );
}

async function render(ui: React.ReactElement) {
  const { default: ReactDOMClient } = await import('react-dom/client');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = ReactDOMClient.createRoot(container);
  await React.act(async () => root.render(ui));
  return {
    container,
    rerender: (next: React.ReactElement) =>
      React.act(async () => root.render(next)),
    unmount: () => React.act(async () => root.unmount()),
  };
}

/** Lets the lazily loaded live preview runtime finish starting. */
async function liveStarted(): Promise<void> {
  await React.act(async () => {
    await vi.dynamicImportSettled();
  });
}

function Heading({ page }: { page: { _id: string; heading: string } }) {
  const live = useLive(page, { query: 'q', variables: {} });
  return <h1>{live.heading}</h1>;
}

describe('useLive', () => {
  beforeEach(() => {
    resetForTests();
    refresh.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns data untouched outside an iframe and ignores editor events', async () => {
    const { container } = await render(
      <Heading page={{ _id: 'hero-1', heading: 'Hi' }} />,
    );
    post({ event: 'prepr:initVE' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'hero-1',
      field: 'heading',
      value: 'Hello',
    });
    await React.act(async () => {});
    expect(container.querySelector('h1')?.textContent).toBe('Hi');
  });

  it('takes no changes inside an iframe until live preview is enabled', async () => {
    stubFramed();
    initLivePreview();
    const { container } = await render(
      <Heading page={{ _id: 'hero-1', heading: 'Hi' }} />,
    );
    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'hero-1',
        field: 'heading',
        value: 'Hello',
      });
    });
    expect(container.querySelector('h1')?.textContent).toBe('Hi');
  });

  it('follows new data inside an iframe while live preview has not started', async () => {
    stubFramed();
    const view = await render(
      <Heading page={{ _id: 'hero-1', heading: 'One' }} />,
    );
    await view.rerender(<Heading page={{ _id: 'hero-1', heading: 'Two' }} />);
    expect(view.container.querySelector('h1')?.textContent).toBe('Two');
  });

  it('never paints the previous data when new data arrives while live', async () => {
    stubFramed();
    initLivePreview({ enabled: true });
    await liveStarted();
    const painted: string[] = [];
    function Recorder({ page }: { page: { _id: string; heading: string } }) {
      const live = useLive(page);
      React.useEffect(() => {
        painted.push(live.heading);
      });
      return <h1>{live.heading}</h1>;
    }
    const view = await render(
      <Recorder page={{ _id: 'hero-1', heading: 'One' }} />,
    );
    painted.length = 0;
    await view.rerender(<Recorder page={{ _id: 'hero-1', heading: 'Two' }} />);
    expect(painted).not.toContain('One');
    expect(view.container.querySelector('h1')?.textContent).toBe('Two');
  });

  it('picks up a registration made before live preview started', async () => {
    stubFramed();
    const { container } = await render(
      <Heading page={{ _id: 'hero-1', heading: 'Hi' }} />,
    );
    initLivePreview({ enabled: true });
    await liveStarted();
    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'hero-1',
        field: 'heading',
        value: 'Hello',
      });
    });
    expect(container.querySelector('h1')?.textContent).toBe('Hello');
  });

  it('reloads without a change a client component cannot render', async () => {
    vi.useFakeTimers();
    stubFramed();
    // Containers of earlier tests still hold tagged headings.
    document.body.innerHTML = '';
    sessionStorage.clear();
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    function Fragile({ page }: { page: { _id: string; heading: string } }) {
      const live = useLive(page);
      // Stands in for a component that throws: the error page has no content.
      return live.heading === 'boom' ? (
        <p>Error</p>
      ) : (
        <h1 data-prepr-encoded="">{live.heading}</h1>
      );
    }
    initLivePreview({ enabled: true });
    await liveStarted();
    const view = await render(
      <Fragile page={{ _id: 'hero-1', heading: 'Hi' }} />,
    );

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'hero-1',
        field: 'heading',
        value: 'boom',
      });
    });
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('__prepr_live_quarantine')).toContain('boom');
    await view.unmount();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  it('sets aside only the change a client component cannot render while the editor keeps typing', async () => {
    vi.useFakeTimers();
    stubFramed();
    document.body.innerHTML = '';
    sessionStorage.clear();
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    function Fragile({ page }: { page: { _id: string; heading: string } }) {
      const live = useLive(page);
      return live.heading === 'boom' ? (
        <p>Error</p>
      ) : (
        <h1 data-prepr-encoded="">{live.heading}</h1>
      );
    }
    initLivePreview({ enabled: true });
    await liveStarted();
    const view = await render(
      <Fragile page={{ _id: 'hero-1', heading: 'Hi' }} />,
    );

    post({ event: 'prepr:initVE' });
    // A change every 100 ms never leaves a full window without a newer one.
    for (let i = 0; i < 5; i++) {
      await React.act(async () => {
        post({
          event: 'prepr:fieldChange',
          itemId: 'hero-1',
          field: `field${i}`,
          value: `t${i}`,
        });
      });
      await React.act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    await React.act(async () => {
      post({
        event: 'prepr:fieldChange',
        itemId: 'hero-1',
        field: 'heading',
        value: 'boom',
      });
    });
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(reload).toHaveBeenCalledTimes(1);
    const quarantined = JSON.parse(
      sessionStorage.getItem('__prepr_live_quarantine') ?? '[]',
    ) as string[];
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0]).toContain('boom');
    await view.unmount();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  it('re-renders with pushed field values inside the editor iframe', async () => {
    stubFramed();
    initLivePreview({ enabled: true });
    await liveStarted();
    const { container } = await render(
      <Heading page={{ _id: 'hero-1', heading: 'Hi' }} />,
    );

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'hero-1',
        field: 'heading',
        value: 'Hello',
      });
    });

    expect(container.querySelector('h1')?.textContent).toBe('Hello');
  });

  it('refetches via the configured fetcher on itemChanged', async () => {
    vi.useFakeTimers();
    stubFramed();
    const fetcher = vi
      .fn()
      .mockResolvedValue({ _id: 'hero-1', heading: 'Saved' });
    initLivePreview({ enabled: true, fetcher });
    await liveStarted();
    const { container } = await render(
      <Heading page={{ _id: 'hero-1', heading: 'Hi' }} />,
    );

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({ event: 'prepr:itemChanged', itemId: 'hero-1' });
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(fetcher).toHaveBeenCalledWith('q', {});
    expect(container.querySelector('h1')?.textContent).toBe('Saved');
    vi.useRealTimers();
  });

  it('stops updating after unmount', async () => {
    stubFramed();
    initLivePreview({ enabled: true });
    await liveStarted();
    const { unmount } = await render(
      <Heading page={{ _id: 'hero-1', heading: 'Hi' }} />,
    );
    await unmount();
    // No assertion beyond "does not throw": unregistered listeners must not fire.
    post({ event: 'prepr:initVE' });
    post({
      event: 'prepr:fieldChange',
      itemId: 'hero-1',
      field: 'heading',
      value: 'x',
    });
  });
});

describe('useLive after a server re-render', () => {
  beforeEach(() => resetForTests());
  afterEach(() => vi.unstubAllGlobals());

  it('keeps typed text when the server sends the stored content again', async () => {
    stubFramed();
    initLivePreview({ enabled: true });
    await liveStarted();
    const first = await render(
      <Heading page={{ _id: 'hero-1', heading: 'Stored' }} />,
    );
    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'hero-1',
        field: 'heading',
        value: 'Typed',
      });
    });
    expect(first.container.textContent).toBe('Typed');
    await first.unmount();

    // The route re-renders on the server without the change, so the
    // component receives the stored value as a new payload.
    const second = await render(
      <Heading page={{ _id: 'hero-1', heading: 'Stored' }} />,
    );
    expect(second.container.textContent).toBe('Typed');
  });
});

describe('PreprRefresh', () => {
  beforeEach(() => {
    resetForTests();
    refresh.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('calls router.refresh on itemChanged inside the iframe', async () => {
    vi.useFakeTimers();
    stubFramed();
    initLivePreview({ enabled: true });
    await liveStarted();
    await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({ event: 'prepr:itemChanged', itemId: 'any' });
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('does nothing unless enabled', async () => {
    vi.useFakeTimers();
    stubFramed();
    await render(<PreprRefresh />);
    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({ event: 'prepr:itemChanged', itemId: 'any' });
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(refresh).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('only takes changes from the allowedEditorOrigins it is given', async () => {
    vi.useFakeTimers();
    stubFramed();
    await render(
      <PreprRefresh
        enabled
        allowedEditorOrigins={['https://cms.example.com']}
      />,
    );
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({ event: 'prepr:itemChanged', itemId: 'any' });
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(refresh).not.toHaveBeenCalled();

    await React.act(async () => {
      post({ event: 'prepr:initVE' }, 'https://cms.example.com');
      post(
        { event: 'prepr:itemChanged', itemId: 'any' },
        'https://cms.example.com',
      );
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('does nothing outside the iframe', async () => {
    await render(<PreprRefresh enabled />);
    await liveStarted();
    post({ event: 'prepr:initVE' });
    post({ event: 'prepr:itemChanged', itemId: 'any' });
    await React.act(async () => {});
    expect(refresh).not.toHaveBeenCalled();
  });

  it('sends a change as soon as it arrives by default', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'p',
        field: 'title',
        value: 'a',
      });
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(syncPreprLiveLog).toHaveBeenCalledTimes(1);
    expect(syncPreprLiveLog).toHaveBeenCalledWith(
      [{ type: 'field', itemId: 'p', field: 'title', value: 'a' }],
      REVISION,
    );
    vi.useRealTimers();
  });

  it('sends a new content revision after every save, so no server reuses a response from before it', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    await render(<PreprRefresh enabled />);
    await liveStarted();
    const type = async (value: string) => {
      await React.act(async () => {
        post({
          event: 'prepr:fieldChange',
          itemId: 'p',
          field: 'title',
          value,
        });
        await vi.advanceTimersByTimeAsync(1);
      });
    };
    const revisionOf = (call: number) =>
      (syncPreprLiveLog.mock.calls[call]?.[1] as { revision: string }).revision;

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
    });
    await type('a');
    await type('ab');
    expect(revisionOf(0)).toMatch(/^[0-9a-f]{32}$/);
    expect(revisionOf(1)).toBe(revisionOf(0));

    await React.act(async () => {
      post({ event: 'prepr:itemChanged', itemId: 'p' });
      await vi.advanceTimersByTimeAsync(200);
    });
    await type('abc');
    expect(revisionOf(2)).toMatch(/^[0-9a-f]{32}$/);
    expect(revisionOf(2)).not.toBe(revisionOf(0));

    // A save with nothing unsaved still starts a new revision.
    await React.act(async () => {
      post({ event: 'prepr:itemChanged', itemId: 'p' });
      await vi.advanceTimersByTimeAsync(200);
    });
    await React.act(async () => {
      post({ event: 'prepr:itemChanged', itemId: 'p' });
      await vi.advanceTimersByTimeAsync(200);
    });
    await type('abcd');
    expect(revisionOf(3)).not.toBe(revisionOf(2));
    vi.useRealTimers();
  });

  it('sends unsaved changes once typing pauses for the syncDebounceMs it is given', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    await render(<PreprRefresh enabled syncDebounceMs={150} />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      for (const value of ['a', 'ab', 'abc']) {
        post({
          event: 'prepr:fieldChange',
          itemId: 'p',
          field: 'title',
          value,
        });
        await vi.advanceTimersByTimeAsync(50);
      }
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(syncPreprLiveLog).toHaveBeenCalledTimes(1);
    expect(syncPreprLiveLog).toHaveBeenCalledWith(
      [{ type: 'field', itemId: 'p', field: 'title', value: 'abc' }],
      REVISION,
    );
    vi.useRealTimers();
  });

  it('still sends changes while an editor keeps typing without a pause', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    await render(<PreprRefresh enabled syncDebounceMs={150} />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      // A key every 100 ms never leaves the 150 ms pause the debounce waits for.
      for (let i = 1; i <= 7; i++) {
        post({
          event: 'prepr:fieldChange',
          itemId: 'p',
          field: 'title',
          value: 'a'.repeat(i),
        });
        await vi.advanceTimersByTimeAsync(100);
      }
    });

    expect(syncPreprLiveLog).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('waits for the syncDebounceMs it is given', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    await render(<PreprRefresh enabled syncDebounceMs={500} />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'p',
        field: 'title',
        value: 'a',
      });
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(syncPreprLiveLog).not.toHaveBeenCalled();

    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(syncPreprLiveLog).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('sends the next change as soon as the previous render answered', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      for (const value of ['a', 'ab']) {
        post({
          event: 'prepr:fieldChange',
          itemId: 'p',
          field: 'title',
          value,
        });
        await vi.advanceTimersByTimeAsync(200);
      }
    });

    expect(syncPreprLiveLog).toHaveBeenCalledTimes(2);
    expect(syncPreprLiveLog).toHaveBeenLastCalledWith(
      [{ type: 'field', itemId: 'p', field: 'title', value: 'ab' }],
      REVISION,
    );
    vi.useRealTimers();
  });

  it('reloads without the change that broke the page, and leaves it out after', async () => {
    vi.useFakeTimers();
    stubFramed();
    sessionStorage.clear();
    syncPreprLiveLog.mockClear();
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const page = document.createElement('main');
    page.innerHTML = '<h1 data-prepr-encoded>Stored</h1>';
    document.body.appendChild(page);
    // A change containing "boom" makes the route render its error page.
    syncPreprLiveLog.mockImplementation(async (log: unknown) => {
      page.innerHTML = JSON.stringify(log).includes('boom')
        ? '<p>Something went wrong</p>'
        : '<h1 data-prepr-encoded>ok</h1>';
      return true;
    });
    await render(<PreprRefresh enabled />);
    await liveStarted();
    const type = async (field: string, value: string) => {
      post({ event: 'prepr:fieldChange', itemId: 'p', field, value });
      await vi.advanceTimersByTimeAsync(1500);
    };

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      await type('title', 'fine');
      await type('intro', 'boom');
    });
    expect(reload).toHaveBeenCalledTimes(1);

    // After the reload the editor sends both changes again.
    page.innerHTML = '<h1 data-prepr-encoded>Stored</h1>';
    syncPreprLiveLog.mockClear();
    await React.act(async () => {
      await type('title', 'fine again');
    });
    const sent = JSON.stringify(syncPreprLiveLog.mock.calls.at(-1)?.[0]);
    expect(sent).toContain('fine again');
    expect(sent).not.toContain('boom');
    expect(reload).toHaveBeenCalledTimes(1);

    page.remove();
    sessionStorage.clear();
    syncPreprLiveLog.mockImplementation(async () => true);
    vi.useRealTimers();
  });

  it('drops pending changes when the editor saves', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'p',
        field: 'title',
        value: 'x',
      });
      post({ event: 'prepr:itemChanged', itemId: 'p' });
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(syncPreprLiveLog).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('sets aside only the change that broke the page while the editor keeps typing', async () => {
    vi.useFakeTimers();
    stubFramed();
    sessionStorage.clear();
    syncPreprLiveLog.mockClear();
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const page = document.createElement('main');
    page.innerHTML = '<h1 data-prepr-encoded>Stored</h1>';
    document.body.appendChild(page);
    await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      // Each change arrives before the previous render's settle window ends.
      for (let i = 0; i < 10; i++) {
        post({
          event: 'prepr:fieldChange',
          itemId: 'p',
          field: 'title',
          value: `t${i}`,
        });
        await vi.advanceTimersByTimeAsync(400);
      }
      post({
        event: 'prepr:fieldChange',
        itemId: 'p',
        field: 'body',
        value: 'boom',
      });
      await vi.advanceTimersByTimeAsync(5);
      page.innerHTML = '<p>Something went wrong</p>';
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(reload).toHaveBeenCalledTimes(1);
    const quarantined = JSON.parse(
      sessionStorage.getItem('__prepr_live_quarantine') ?? '[]',
    ) as string[];
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0]).toContain('boom');
    page.remove();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  it('stops watching the render once unmounted', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    // A render that never answers keeps the watch on it running.
    syncPreprLiveLog.mockImplementation(() => new Promise<boolean>(() => {}));
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const page = document.createElement('main');
    page.innerHTML = '<h1 data-prepr-encoded>Stored</h1>';
    document.body.appendChild(page);
    const view = await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'p',
        field: 'title',
        value: 'v',
      });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(syncPreprLiveLog).toHaveBeenCalledTimes(1);
    // Past the window client components get to break the page in.
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    await view.unmount();
    page.innerHTML = '<p>A page without Prepr content</p>';
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(reload).not.toHaveBeenCalled();
    page.remove();
    syncPreprLiveLog.mockImplementation(async () => true);
    vi.useRealTimers();
  });

  it('does not reload when the editor follows a link to a page without Prepr content', async () => {
    vi.useFakeTimers();
    stubFramed();
    sessionStorage.clear();
    syncPreprLiveLog.mockClear();
    const reload = vi.fn();
    const location = { href: 'https://site.test/', pathname: '/', reload };
    vi.stubGlobal('location', location);
    const page = document.createElement('main');
    page.innerHTML = '<h1 data-prepr-encoded>Stored</h1>';
    document.body.appendChild(page);
    await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      post({
        event: 'prepr:fieldChange',
        itemId: 'p',
        field: 'title',
        value: 'v',
      });
      await vi.advanceTimersByTimeAsync(150);
      location.pathname = '/about';
      page.innerHTML = '<p>A page without Prepr content</p>';
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('__prepr_live_quarantine')).toBeNull();
    page.remove();
    vi.useRealTimers();
  });

  it('stops sending changes when this Next.js version cannot re-render with them', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    syncPreprLiveLog.mockImplementation(async () => false);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const page = document.createElement('main');
    page.innerHTML = '<h1 data-prepr-encoded>Stored</h1>';
    document.body.appendChild(page);
    await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' });
      for (const value of ['a', 'ab', 'abc']) {
        post({
          event: 'prepr:fieldChange',
          itemId: 'p',
          field: 'title',
          value,
        });
        await vi.advanceTimersByTimeAsync(200);
      }
      // Nothing watches the page once the route cannot re-render.
      await vi.advanceTimersByTimeAsync(400);
      page.innerHTML = '<p>A page without Prepr content</p>';
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(syncPreprLiveLog).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    page.remove();
    syncPreprLiveLog.mockImplementation(async () => true);
    vi.useRealTimers();
  });

  it('ignores changes from a page that is not the Prepr editor', async () => {
    vi.useFakeTimers();
    stubFramed();
    syncPreprLiveLog.mockClear();
    await render(<PreprRefresh enabled />);
    await liveStarted();

    await React.act(async () => {
      post({ event: 'prepr:initVE' }, 'https://attacker.example');
      post(
        { event: 'prepr:fieldChange', itemId: 'p', field: 'title', value: 'x' },
        'https://attacker.example',
      );
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(syncPreprLiveLog).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
