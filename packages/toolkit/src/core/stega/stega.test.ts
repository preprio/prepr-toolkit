import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { vercelStegaCombine, vercelStegaSplit } from '@vercel/stega';

import { createStegaController, stegaClean } from './index';

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

// visible text carrying a hidden { origin, href } payload
function encode(
  visible: string,
  href = 'https://edit.example.com/entry/123',
  origin = 'https://cms.example.com',
): string {
  return vercelStegaCombine(visible, { origin, href });
}

describe('stegaClean', () => {
  it('strips the invisible stega characters from an encoded string', () => {
    const visible = 'Hello world';
    const encoded = encode(visible);

    expect(encoded).not.toBe(visible);
    expect(encoded.length).toBeGreaterThan(visible.length);

    expect(stegaClean(encoded)).toBe(visible);
  });

  it('returns plain text unchanged when there is nothing to strip', () => {
    expect(stegaClean('nothing encoded here')).toBe('nothing encoded here');
  });

  it('returns empty string for empty input', () => {
    expect(stegaClean('')).toBe('');
  });
});

describe('createStegaController', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  afterEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  it('start() injects a single <style data-prepr-stega> tag marking encoded elements', () => {
    const controller = createStegaController({ onEdit: vi.fn() });
    controller.start();

    const styles = document.querySelectorAll('style[data-prepr-stega]');
    expect(styles.length).toBe(1);

    const css = styles[0]!.textContent ?? '';
    expect(css).toContain('[data-prepr-encoded]');
    expect(css).toContain('outline');
    // Never shifts the site's layout or overrides its animations.
    expect(css).not.toContain('position');
    expect(css).not.toMatch(/animation|transition/);

    controller.stop();
  });

  it('start() mounts the hover chrome in a shadow root with a clickable label', () => {
    const controller = createStegaController({ onEdit: vi.fn() });
    controller.start();

    const host = document.querySelector('prepr-visual-editor');
    expect(host?.shadowRoot).toBeTruthy();
    expect(host?.hasAttribute('data-label-action')).toBe(true);

    controller.stop();
    expect(document.querySelector('prepr-visual-editor')).toBeNull();
  });

  it('start() scans the DOM and tags a planted stega-encoded node', () => {
    const p = document.createElement('p');
    p.textContent = encode('Editable heading');
    document.body.appendChild(p);

    const controller = createStegaController({ onEdit: vi.fn() });
    controller.start();

    const tagged = document.querySelectorAll('[data-prepr-encoded]');
    expect(tagged.length).toBe(1);
    expect(p.getAttribute('data-prepr-href')).toBe(
      'https://edit.example.com/entry/123',
    );
    expect(p.getAttribute('data-prepr-origin')).toBe('https://cms.example.com');

    controller.stop();
  });

  it('stop() removes the injected style tag and hover chrome', () => {
    const p = document.createElement('p');
    p.textContent = encode('Editable heading');
    document.body.appendChild(p);

    const controller = createStegaController({ onEdit: vi.fn() });
    controller.start();
    controller.stop();

    expect(document.querySelectorAll('style[data-prepr-stega]').length).toBe(0);
    expect(document.querySelector('prepr-visual-editor')).toBeNull();
  });

  it('keeps elements editable when edit mode is turned off and on again after auto-clean stripped the page', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    const p = document.createElement('p');
    p.textContent = encode(
      'Editable heading',
      'https://edit.example.com/content/edit/entity-1?field=meta_title',
    );
    document.body.appendChild(p);
    vi.spyOn(p, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(40, 100, 300, 32),
    );
    const autoClean = createStegaAutoClean();
    autoClean.start();
    expect(p.textContent).toBe('Editable heading');

    const onEdit = vi.fn();
    const controller = createStegaController({ onEdit });
    controller.start();
    controller.stop();
    controller.start();

    p.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    await nextFrame();
    await nextFrame();
    const shadow = document.querySelector('prepr-visual-editor')!.shadowRoot!;
    shadow.querySelector<HTMLElement>('.box.hover .label')!.click();
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        href: 'https://edit.example.com/content/edit/entity-1?field=meta_title',
        field: 'meta_title',
      }),
    );

    controller.stop();
    autoClean.stop();
  });

  it('does not tag plain (non-encoded) text nodes', () => {
    const p = document.createElement('p');
    p.textContent = 'Just plain text, no stega';
    document.body.appendChild(p);

    const controller = createStegaController({ onEdit: vi.fn() });
    controller.start();

    expect(document.querySelectorAll('[data-prepr-encoded]').length).toBe(0);

    controller.stop();
  });

  it('hovering an encoded element labels it with its field and the label click fires onEdit', async () => {
    const p = document.createElement('p');
    p.textContent = encode(
      'Editable heading',
      'https://edit.example.com/content/edit/entity-1?field=meta_title',
    );
    document.body.appendChild(p);
    vi.spyOn(p, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(40, 100, 300, 32),
    );

    const onEdit = vi.fn();
    const controller = createStegaController({ onEdit });
    controller.start();

    p.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    await nextFrame();
    await nextFrame();

    const shadow = document.querySelector('prepr-visual-editor')!.shadowRoot!;
    const hover = shadow.querySelector<HTMLElement>('.box.hover')!;
    expect(hover.hasAttribute('data-visible')).toBe(true);
    const label = hover.querySelector<HTMLElement>('.label')!;
    expect(label.textContent).toBe('Meta title');

    label.click();
    expect(onEdit).toHaveBeenCalledWith({
      href: 'https://edit.example.com/content/edit/entity-1?field=meta_title',
      origin: 'https://cms.example.com',
      id: 'entity-1',
      field: 'meta_title',
      locale: undefined,
    });
    // Clicking the element itself is left to the page.
    onEdit.mockClear();
    p.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onEdit).not.toHaveBeenCalled();

    controller.stop();
  });

  it('keeps the hover while the pointer is on the label, and ends it off any encoded element', async () => {
    const p = document.createElement('p');
    p.textContent = encode('Editable heading');
    const plain = document.createElement('div');
    document.body.append(p, plain);
    vi.spyOn(p, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(40, 100, 300, 32),
    );

    const controller = createStegaController({ onEdit: vi.fn() });
    controller.start();
    const host = document.querySelector('prepr-visual-editor')!;
    const hover = host.shadowRoot!.querySelector<HTMLElement>('.box.hover')!;

    p.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    await nextFrame();
    await nextFrame();
    expect(hover.hasAttribute('data-visible')).toBe(true);

    // Events from inside the shadow root reach the page retargeted to its host.
    host.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    await nextFrame();
    expect(hover.hasAttribute('data-visible')).toBe(true);

    plain.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    await nextFrame();
    await nextFrame();
    expect(hover.hasAttribute('data-visible')).toBe(false);

    controller.stop();
  });

  it('tooltip: false — no hover chrome or marks, cursor-only styles, clicking the element fires onEdit', () => {
    const p = document.createElement('p');
    // id, field, and locale are parsed out of the encoded edit URL, so the
    // click payload carries them without the page setting any attribute.
    p.textContent = encode(
      'Editable heading',
      'https://edit.example.com/content/edit/entity-1?field=heading&locale=en-GB',
    );
    document.body.appendChild(p);

    const onEdit = vi.fn();
    const controller = createStegaController({ onEdit, tooltip: false });
    controller.start();

    expect(document.querySelector('prepr-visual-editor')).toBeNull();
    const style = document.querySelector('style[data-prepr-stega]');
    expect(style?.textContent).toBe('[data-prepr-encoded]{cursor:pointer}');

    p.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(onEdit).toHaveBeenCalledWith({
      href: 'https://edit.example.com/content/edit/entity-1?field=heading&locale=en-GB',
      origin: 'https://cms.example.com',
      id: 'entity-1',
      field: 'heading',
      locale: 'en-GB',
    });

    controller.stop();
    expect(document.querySelector('style[data-prepr-stega]')).toBeNull();
  });

  it('start() is idempotent — calling twice does not inject a second style tag', () => {
    const controller = createStegaController({ onEdit: vi.fn() });
    controller.start();
    controller.start();

    expect(document.querySelectorAll('style[data-prepr-stega]').length).toBe(1);

    controller.stop();
  });
});

describe('createStegaAutoClean', () => {
  it('start() strips encoded text and tags the parent synchronously', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    document.body.innerHTML = '';
    const h1 = document.createElement('h1');
    h1.textContent = encode('Hello world');
    document.body.appendChild(h1);

    const autoClean = createStegaAutoClean();
    autoClean.start();

    // No idle callback, no timers: the first scan must complete before
    // start() returns, or a reload racing it leaves tagged-but-encoded text.
    expect(h1.textContent).toBe('Hello world');
    expect(h1.hasAttribute('data-prepr-encoded')).toBe(true);
    expect(h1.getAttribute('data-prepr-href')).toBe(
      'https://edit.example.com/entry/123',
    );

    autoClean.stop();
    document.body.innerHTML = '';
  });

  it('keeps a site-set previewAttrs target when encoded text inside it resolves to it', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    document.body.innerHTML = '';
    // A product card tagged by the site, holding an encoded badge whose
    // `data-prepr-edit-target` makes the card its overlay target.
    const card = document.createElement('article');
    card.setAttribute('data-prepr-edit-target', '');
    card.setAttribute('data-prepr-encoded', '');
    card.setAttribute('data-prepr-id', 'page-1');
    card.setAttribute('data-prepr-field', 'content.items.006.items.products');
    const badge = document.createElement('span');
    badge.textContent = encode(
      'From the range',
      'https://edit.example.com/content/edit/page-1?field=content.items.006.items.label',
    );
    card.appendChild(badge);
    document.body.appendChild(card);

    const autoClean = createStegaAutoClean();
    autoClean.start();

    expect(badge.textContent).toBe('From the range');
    expect(card.getAttribute('data-prepr-field')).toBe(
      'content.items.006.items.products',
    );
    expect(card.hasAttribute('data-prepr-href')).toBe(false);

    autoClean.stop();
    document.body.innerHTML = '';
  });

  it('leaves plain text alone', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    document.body.innerHTML = '';
    const p = document.createElement('p');
    p.textContent = 'nothing encoded here';
    document.body.appendChild(p);

    const autoClean = createStegaAutoClean();
    autoClean.start();

    expect(p.textContent).toBe('nothing encoded here');
    expect(p.hasAttribute('data-prepr-encoded')).toBe(false);

    autoClean.stop();
    document.body.innerHTML = '';
  });
});

describe('createStegaAutoClean document.title', () => {
  it('strips stega characters from the document title', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    document.body.innerHTML = '';
    document.title = encode('Homepage');

    const autoClean = createStegaAutoClean();
    autoClean.start();

    expect(document.title).toBe('Homepage');
    autoClean.stop();
  });

  it('strips a title set later by client-side navigation', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    document.body.innerHTML = '<main id="main"></main>';
    document.title = 'Homepage';

    const autoClean = createStegaAutoClean();
    autoClean.start();

    // A router swaps the page content and sets the new page's title.
    const heading = document.createElement('h1');
    heading.textContent = encode('Pricing');
    document.getElementById('main')!.appendChild(heading);
    document.title = encode('Pricing');

    await vi.waitFor(() => expect(heading.textContent).toBe('Pricing'));
    expect(document.title).toBe('Pricing');
    autoClean.stop();
  });
});

describe('stega auto-clean reveals hidden content', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('tags a node that had no layout box at clean time once it is revealed', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');

    // A collapsed dropdown: the text is in the DOM but the panel generates no
    // box, so the first clean strips the payload with nothing to tag.
    document.body.innerHTML = `<nav><div id="panel"><a id="item">${encode('Digital leaders')}</a></div></nav>`;
    const item = document.getElementById('item')!;

    // happy-dom reports a box even for display:none, so the collapsed state is
    // emulated directly: no client rects until the dropdown "opens".
    let open = false;
    vi.spyOn(item, 'getClientRects').mockImplementation(
      () => (open ? [{}] : []) as unknown as DOMRectList,
    );

    const autoClean = createStegaAutoClean();
    autoClean.start();

    // stripped for the visitor, but not yet editable
    expect(item.textContent).toBe('Digital leaders');
    expect(item.hasAttribute('data-prepr-encoded')).toBe(false);

    // opening the dropdown changes only an inline style: no text mutation and
    // no added nodes, which is exactly the case that used to be missed.
    open = true;
    document.getElementById('panel')!.setAttribute('style', 'display:block');

    await vi.waitFor(() =>
      expect(item.hasAttribute('data-prepr-encoded')).toBe(true),
    );
    expect(item.getAttribute('data-prepr-href')).toBe(
      'https://edit.example.com/entry/123',
    );

    autoClean.stop();
  });

  it('still tags a hidden node after the cleaner is stopped and started again', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');

    document.body.innerHTML = `<nav><div id="panel"><a id="item">${encode('Digital leaders')}</a></div></nav>`;
    const item = document.getElementById('item')!;
    let open = false;
    vi.spyOn(item, 'getClientRects').mockImplementation(
      () => (open ? [{}] : []) as unknown as DOMRectList,
    );

    // React StrictMode mounts, unmounts and remounts the preview: the first
    // instance strips the text, so the second one finds nothing to decode.
    const first = createStegaAutoClean();
    first.start();
    first.stop();
    const second = createStegaAutoClean();
    second.start();

    open = true;
    document.getElementById('panel')!.setAttribute('style', 'display:block');

    await vi.waitFor(() =>
      expect(item.hasAttribute('data-prepr-encoded')).toBe(true),
    );

    second.stop();
  });

  it('tags a node revealed by a viewport resize', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');

    // A desktop-only nav (`hidden lg:flex`) loaded in a narrow frame: widening
    // the viewport reveals it through a media query, without any DOM mutation.
    document.body.innerHTML = `<nav><a id="item">${encode('Pricing')}</a></nav>`;
    const item = document.getElementById('item')!;
    let wide = false;
    vi.spyOn(item, 'getClientRects').mockImplementation(
      () => (wide ? [{}] : []) as unknown as DOMRectList,
    );

    const autoClean = createStegaAutoClean();
    autoClean.start();
    expect(item.hasAttribute('data-prepr-encoded')).toBe(false);

    wide = true;
    window.dispatchEvent(new Event('resize'));

    await vi.waitFor(() =>
      expect(item.hasAttribute('data-prepr-encoded')).toBe(true),
    );

    autoClean.stop();
  });
});

describe('stega auto-clean hidden-node retries', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('checks hidden nodes at most once per frame while styles keep changing', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');

    document.body.innerHTML = `<div id="anim"></div><a id="item">${encode('Pricing')}</a>`;
    const item = document.getElementById('item')!;
    const rects = vi
      .spyOn(item, 'getClientRects')
      .mockReturnValue([] as unknown as DOMRectList);

    const autoClean = createStegaAutoClean();
    autoClean.start();
    rects.mockClear();

    // An animation toggling a class on every tick: each toggle is its own
    // mutation batch with no text in it.
    const anim = document.getElementById('anim')!;
    for (let i = 0; i < 10; i++) {
      anim.className = `step-${i}`;
      await Promise.resolve();
      await Promise.resolve();
    }
    await nextFrame();

    expect(rects.mock.calls.length).toBeGreaterThan(0);
    expect(rects.mock.calls.length).toBeLessThanOrEqual(2);
    autoClean.stop();
  });
});

describe('stega auto-clean mutation batching', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('cleans every batch when mutations arrive faster than the debounce', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');

    document.body.innerHTML = '<div id="root"></div>';
    const root = document.getElementById('root')!;

    const autoClean = createStegaAutoClean();
    autoClean.start();

    // Streaming SSR / hydration: each append restarts the 50ms debounce, so
    // every batch but the last used to be discarded with its nodes still
    // encoded and untagged.
    const nodes: HTMLElement[] = [];
    for (let i = 0; i < 5; i++) {
      const p = document.createElement('p');
      p.textContent = encode(`Item ${i}`);
      root.appendChild(p);
      nodes.push(p);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    await vi.waitFor(() => {
      nodes.forEach((node, i) => {
        expect(node.textContent).toBe(`Item ${i}`);
        expect(node.hasAttribute('data-prepr-encoded')).toBe(true);
      });
    });

    autoClean.stop();
  });
});

describe('stega auto-clean in-place text updates', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  // A visible element, as in a real browser; happy-dom reports no layout.
  function visibleSpan(text: string): HTMLSpanElement {
    const span = document.createElement('span');
    span.textContent = text;
    vi.spyOn(span, 'getClientRects').mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    document.body.appendChild(span);
    return span;
  }

  // React reuses a text node when only its string changes (a tab label, a
  // monthly/annual toggle): it writes `nodeValue`, which arrives as a
  // characterData mutation rather than an added node.
  it('cleans a text node the framework rewrites with new encoded content', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    const price = visibleSpan('plain before hydration');

    const autoClean = createStegaAutoClean();
    autoClean.start();

    price.firstChild!.nodeValue = encode(
      'Billed monthly',
      'https://edit.example.com/entry/monthly',
    );

    await vi.waitFor(() => {
      expect(price.textContent).toBe('Billed monthly');
      expect(price.getAttribute('data-prepr-href')).toBe(
        'https://edit.example.com/entry/monthly',
      );
    });

    autoClean.stop();
  });

  it('cleans a previously cleaned text node rewritten with different encoded content', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    const price = visibleSpan(
      encode('Billed monthly', 'https://edit.example.com/entry/monthly'),
    );

    const autoClean = createStegaAutoClean();
    autoClean.start();
    expect(price.textContent).toBe('Billed monthly');

    price.firstChild!.nodeValue = encode(
      'Billed yearly',
      'https://edit.example.com/entry/annual',
    );

    await vi.waitFor(() => {
      expect(price.textContent).toBe('Billed yearly');
      expect(price.getAttribute('data-prepr-href')).toBe(
        'https://edit.example.com/entry/annual',
      );
    });

    autoClean.stop();
  });
});

describe('stega auto-clean undecodable fragments', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  // Prepr rich-text (HTML) fields can spread one payload over several text
  // nodes, e.g. `<li>Personalization{23 chars}</li><li>A/B testing{277
  // chars}</li>`. No single node decodes, but every one must still be stripped.
  function fragmentOf(visible: string, from: number, to: number): string {
    const { encoded } = vercelStegaSplit(encode(visible));
    return visible + encoded.slice(from, to);
  }

  it('strips a stega run that does not decode on its own', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    document.body.innerHTML = `<ul><li id="a">${fragmentOf('Personalization', 0, 23)}</li><li id="b">${fragmentOf('A/B testing', 23, 300)}</li></ul>`;

    const autoClean = createStegaAutoClean();
    autoClean.start();

    expect(document.getElementById('a')!.textContent).toBe('Personalization');
    expect(document.getElementById('b')!.textContent).toBe('A/B testing');
    // Nothing decodable, so nothing to open in the CMS.
    expect(document.querySelector('[data-prepr-encoded]')).toBeNull();

    autoClean.stop();
  });

  it('strips an undecodable fragment inserted after start', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    const autoClean = createStegaAutoClean();
    autoClean.start();

    const li = document.createElement('li');
    li.textContent = fragmentOf('Visual editing', 0, 40);
    document.body.appendChild(li);

    await vi.waitFor(() => expect(li.textContent).toBe('Visual editing'));

    autoClean.stop();
  });

  it('leaves undecodable fragments in place when autoClean is disabled', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');
    const raw = fragmentOf('Personalization', 0, 23);
    document.body.innerHTML = `<p id="p">${raw}</p>`;

    const autoClean = createStegaAutoClean({ enabled: false });
    autoClean.start();

    expect(document.getElementById('p')!.textContent).toBe(raw);
    autoClean.stop();
  });
});

describe('createStegaAutoClean autoClean disabled', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('leaves the encoded text in place but still tags for click-to-edit', async () => {
    const { createStegaAutoClean } = await import('./auto-clean');

    const h1 = document.createElement('h1');
    const encoded = encode('Hello world');
    h1.textContent = encoded;
    document.body.appendChild(h1);
    document.title = encode('Homepage');

    const autoClean = createStegaAutoClean({ enabled: false });
    autoClean.start();

    expect(h1.textContent).toBe(encoded);
    expect(document.title).toBe(encode('Homepage'));
    // Editing must keep working for a site that strips the characters itself.
    expect(h1.getAttribute('data-prepr-href')).toBe(
      'https://edit.example.com/entry/123',
    );

    autoClean.stop();
  });
});
