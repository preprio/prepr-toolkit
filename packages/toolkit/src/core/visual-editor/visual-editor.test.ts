import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StegaEditPayload } from '../stega';
import { createVisualEditor, type VisualEditor } from './index';

function tagged(field: string, tag = 'h2'): HTMLElement {
  const el = document.createElement(tag);
  el.textContent = 'Editable';
  el.setAttribute('data-prepr-encoded', '');
  el.setAttribute(
    'data-prepr-href',
    `https://acme.prepr.io/content/edit/item-1?field=${field}`,
  );
  el.setAttribute('data-prepr-origin', 'Prepr');
  el.setAttribute('data-prepr-id', 'item-1');
  el.setAttribute('data-prepr-field', field);
  el.setAttribute('data-prepr-locale', 'en-US');
  document.body.appendChild(el);
  return el;
}

function shadow(): ShadowRoot {
  const host = document.querySelector('prepr-visual-editor');
  if (!host?.shadowRoot) throw new Error('visual editor not mounted');
  return host.shadowRoot;
}

function box(kind: 'hover' | 'selected'): HTMLElement {
  return shadow().querySelector<HTMLElement>(`.box.${kind}`)!;
}

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

function rect(el: HTMLElement): void {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(40, 100, 300, 32),
  );
}

describe('createVisualEditor', () => {
  let editor: VisualEditor;
  let onEdit: ReturnType<typeof vi.fn<(payload: StegaEditPayload) => void>>;

  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    onEdit = vi.fn<(payload: StegaEditPayload) => void>();
    editor = createVisualEditor({ onEdit });
  });

  afterEach(() => {
    editor.stop();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('mounts its chrome in a shadow root outside <body>', () => {
    editor.start();
    const host = document.querySelector('prepr-visual-editor');
    expect(host?.parentElement).toBe(document.documentElement);
    expect(box('hover')).toBeTruthy();
    expect(box('selected')).toBeTruthy();
    // Clicks select the field itself; the label never takes the pointer.
    expect(host?.hasAttribute('data-label-action')).toBe(false);
  });

  it('outlines and labels the hovered field', async () => {
    const heading = tagged('stack.items.000.title');
    rect(heading);
    editor.start();

    heading.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    await nextFrame();
    await nextFrame();

    expect(box('hover').hasAttribute('data-visible')).toBe(true);
    expect(box('hover').textContent).toBe('Title');
    expect(box('hover').style.transform).toBe('translate3d(34px, 94px, 0)');
  });

  it('selects a clicked field and requests the edit, keeping the page from acting on it', () => {
    const link = tagged('cta_label', 'a');
    link.setAttribute('href', '/elsewhere');
    const pageHandler = vi.fn();
    document.addEventListener('click', pageHandler);
    editor.start();

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(pageHandler).not.toHaveBeenCalled();
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'item-1',
        field: 'cta_label',
        locale: 'en-US',
      }),
    );
    document.removeEventListener('click', pageHandler);
  });

  describe('images of the open item', () => {
    const HERO =
      'https://demo.stream.prepr.io/1fwxobmosdis/w_2000,ex_0,ey_0,ew_800,eh_400/hero.jpg';
    const ASSETS = [
      {
        key: 'https://demo.stream.prepr.io/1fwxobmosdis/{format}/hero.jpg',
        field: 'content.items.c1.items.image',
      },
    ];

    function image(src: string): HTMLImageElement {
      const img = document.createElement('img');
      img.setAttribute('src', src);
      document.body.appendChild(img);
      return img;
    }

    it('makes an image showing one of its assets clickable as that field', () => {
      const img = image(HERO);
      editor.start();
      editor.setCurrentItem('page-1');
      editor.setAssets(ASSETS);

      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      });
      img.dispatchEvent(click);

      expect(click.defaultPrevented).toBe(true);
      expect(onEdit).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'page-1',
          field: 'content.items.c1.items.image',
        }),
      );
      expect(box('selected').textContent).toBe('Image');
    });

    it('focuses the gallery image of the asset the editor names, not the first one', async () => {
      const gallery = [
        'https://demo.stream.prepr.io/a1aaaaaaaaaa/w_800/one.jpg',
        'https://demo.stream.prepr.io/b2bbbbbbbbbb/w_800/two.jpg',
        'https://demo.stream.prepr.io/c3cccccccccc/w_800/three.jpg',
      ];
      const imgs = gallery.map(image);
      const rectSpies = imgs.map((img, i) =>
        vi
          .spyOn(img, 'getBoundingClientRect')
          .mockReturnValue(new DOMRect(40, 1000 * (i + 1), 300, 200)),
      );
      editor.start();
      editor.setCurrentItem('product-1');
      editor.setAssets(
        gallery.map((url) => ({
          key: url.replace('w_800', '{format}'),
          field: 'gallery',
        })),
      );

      await expect(
        editor.focusField({
          field: 'gallery',
          id: 'product-1',
          asset: 'https://demo.stream.prepr.io/b2bbbbbbbbbb/{format}/two.jpg',
        }),
      ).resolves.toBe(true);

      // Only the second image was measured to scroll it into view.
      expect(rectSpies[1]).toHaveBeenCalled();
      expect(rectSpies[0]).not.toHaveBeenCalled();
    });

    it('focuses the visible copy of a gallery image, not a hidden stacked one', async () => {
      // A slider stacks every image in the main viewer and fades out all but
      // the active one; the thumbnail is the copy an editor can see.
      const url = 'https://demo.stream.prepr.io/b2bbbbbbbbbb/w_800/two.jpg';
      const stacked = image(url);
      stacked.style.opacity = '0';
      const thumbnail = image(url);
      const stackedRect = vi
        .spyOn(stacked, 'getBoundingClientRect')
        .mockReturnValue(new DOMRect(40, 1000, 300, 200));
      const thumbnailRect = vi
        .spyOn(thumbnail, 'getBoundingClientRect')
        .mockReturnValue(new DOMRect(40, 1300, 80, 80));
      editor.start();
      editor.setCurrentItem('product-1');
      editor.setAssets([
        { key: url.replace('w_800', '{format}'), field: 'gallery' },
      ]);

      await expect(
        editor.focusField({ field: 'gallery', id: 'product-1', asset: url }),
      ).resolves.toBe(true);

      expect(thumbnailRect).toHaveBeenCalled();
      expect(stackedRect).not.toHaveBeenCalled();
    });

    it('tags images the page renders later', async () => {
      editor.start();
      editor.setCurrentItem('page-1');
      editor.setAssets(ASSETS);
      const img = image(HERO.replace('w_2000', 'w_640'));
      await Promise.resolve();
      await nextFrame();
      expect(img.getAttribute('data-prepr-field')).toBe(
        'content.items.c1.items.image',
      );
    });

    it('leaves images alone without an asset list, and untags on stop', () => {
      const img = image(HERO);
      editor.start();
      editor.setCurrentItem('page-1');
      expect(img.hasAttribute('data-prepr-encoded')).toBe(false);
      editor.setAssets(ASSETS);
      expect(img.hasAttribute('data-prepr-encoded')).toBe(true);
      editor.stop();
      expect(img.hasAttribute('data-prepr-encoded')).toBe(false);
    });

    describe('an image the editor removed', () => {
      const REMOVED = 'data-prepr-removed';
      const OTHER =
        'https://demo.stream.prepr.io/2abcdefghijk/w_2000/other.jpg';
      const OTHER_ASSET = {
        key: 'https://demo.stream.prepr.io/2abcdefghijk/{format}/other.jpg',
        field: 'content.items.c1.items.image',
      };

      const settle = async (): Promise<void> => {
        await Promise.resolve();
        await nextFrame();
      };

      function removed(): HTMLImageElement {
        const img = image(HERO);
        editor.start();
        editor.setCurrentItem('page-1');
        editor.setAssets(ASSETS);
        editor.setAssets([]);
        return img;
      }

      it('stays on the page faded, still clickable as its field', () => {
        const img = removed();
        expect(img.hasAttribute(REMOVED)).toBe(true);
        expect(img.getAttribute('data-prepr-field')).toBe(
          'content.items.c1.items.image',
        );

        const click = new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
        });
        img.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(true);
        expect(onEdit).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'page-1',
            field: 'content.items.c1.items.image',
          }),
        );
      });

      it('fades with a stylesheet that respects reduced motion', () => {
        removed();
        const css = [...document.querySelectorAll('style')]
          .map((style) => style.textContent)
          .join('');
        expect(css).toContain(`[${REMOVED}]`);
        expect(css).toContain('opacity:.2');
        expect(css).toContain('prefers-reduced-motion');
      });

      it('returns to normal when the asset is back', () => {
        const img = removed();
        editor.setAssets(ASSETS);
        expect(img.hasAttribute(REMOVED)).toBe(false);
        expect(img.hasAttribute('data-prepr-encoded')).toBe(true);
      });

      it('makes way for the image picked in its place', async () => {
        const img = removed();
        editor.setAssets([OTHER_ASSET]);
        img.setAttribute('src', OTHER);
        await settle();
        expect(img.hasAttribute(REMOVED)).toBe(false);
        expect(img.getAttribute('data-prepr-field')).toBe(
          'content.items.c1.items.image',
        );
      });

      it('stays faded after save until the page renders the saved item', async () => {
        const img = removed();
        editor.itemSaved();
        await settle();
        expect(img.hasAttribute(REMOVED)).toBe(true);

        img.remove();
        await settle();
        // The same asset shown again later is no longer a removed one.
        const again = image(HERO);
        await settle();
        expect(again.hasAttribute(REMOVED)).toBe(false);
        expect(again.hasAttribute('data-prepr-encoded')).toBe(false);
      });

      it('is forgotten when another item opens', () => {
        const img = removed();
        editor.setCurrentItem('page-2');
        expect(img.hasAttribute(REMOVED)).toBe(false);
      });

      it('loses its mark on stop', () => {
        const img = removed();
        editor.stop();
        expect(img.hasAttribute(REMOVED)).toBe(false);
      });
    });
  });

  it('lets an Alt-click through to the page', () => {
    const link = tagged('cta_label', 'a');
    editor.start();

    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      altKey: true,
    });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(false);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('ignores clicks outside tagged content', () => {
    const plain = document.createElement('p');
    document.body.appendChild(plain);
    editor.start();

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    plain.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(false);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('focusField scrolls to and selects the field the editor sent, padded indices included', async () => {
    const heading = tagged('stack.items.0.title');
    rect(heading);
    const scroll = vi.fn();
    heading.scrollIntoView = scroll;
    editor.start();

    await expect(
      editor.focusField({ field: 'stack.items.000.title', id: 'item-1' }),
    ).resolves.toBe(true);
    await nextFrame();

    expect(window.scrollTo).toHaveBeenCalled();
    expect(box('selected').hasAttribute('data-visible')).toBe(true);
    expect(box('selected').textContent).toBe('Title');
  });

  it('focusField waits for content that is tagged a moment later', async () => {
    editor.start();
    const pending = editor.focusField({ field: 'intro' });
    setTimeout(() => {
      tagged('intro').scrollIntoView = vi.fn();
    }, 200);
    await expect(pending).resolves.toBe(true);
  });

  it('focusField settles a superseded request as not found', async () => {
    editor.start();
    const first = editor.focusField({ field: 'missing' });
    const el = tagged('title');
    el.scrollIntoView = vi.fn();
    await editor.focusField({ field: 'title' });
    await expect(first).resolves.toBe(false);
  });

  it('Escape clears the selection', async () => {
    const heading = tagged('title');
    rect(heading);
    editor.start();
    heading.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    await nextFrame();
    expect(box('selected').hasAttribute('data-visible')).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextFrame();
    expect(box('selected').hasAttribute('data-visible')).toBe(false);
  });

  it('stop() removes its chrome but keeps the tags, so a restart still finds the content', () => {
    const heading = tagged('title');
    editor.start();
    editor.stop();

    expect(document.querySelector('prepr-visual-editor')).toBeNull();
    expect(
      document.querySelector('style[data-prepr-visual-editor]'),
    ).toBeNull();
    expect(heading.hasAttribute('data-prepr-encoded')).toBe(true);

    editor.start();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    heading.dispatchEvent(click);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('reports which list item was clicked and selects just that item', async () => {
    const entry = tagged('content.2', 'div');
    entry.innerHTML = '<ul><li>One</li><li id="second">Two</li></ul>';
    const second = entry.querySelector<HTMLElement>('#second')!;
    rect(second);
    editor.start();

    second.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    await nextFrame();

    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ field: 'content.2', block: 1 }),
    );
    expect(box('selected').textContent).toBe('Content');
  });

  it('reports no list item for a field that is itself a list item', () => {
    const list = document.createElement('ul');
    document.body.appendChild(list);
    list.appendChild(tagged('tags.0', 'li'));
    const second = list.appendChild(tagged('tags.1', 'li'));
    editor.start();

    second.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit.mock.calls[0][0]).toMatchObject({ field: 'tags.1' });
    expect(onEdit.mock.calls[0][0]).not.toHaveProperty('block');
  });

  it('focusField with a block selects that list item', async () => {
    const entry = tagged('content.2', 'div');
    entry.innerHTML =
      '<ol><li>One</li><li>Two</li><li id="third">Three</li></ol>';
    const third = entry.querySelector<HTMLElement>('#third')!;
    third.scrollIntoView = vi.fn();
    editor.start();

    await expect(
      editor.focusField({ field: 'content.2', block: 2 }),
    ).resolves.toBe(true);
    expect(window.scrollTo).toHaveBeenCalled();
  });

  it('sends the entry id of a clicked dynamic content entry', () => {
    const entry = tagged('content.4', 'div');
    entry.setAttribute('data-prepr-entry-id', 'element-7');
    editor.start();

    entry.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );

    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ field: 'content.4', entryId: 'element-7' }),
    );
  });

  it('hides the selected outline while something else covers the element', async () => {
    const heading = tagged('title');
    rect(heading);
    const menu = document.createElement('nav');
    document.body.appendChild(menu);
    editor.start();
    heading.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );

    const fromPoint = vi.spyOn(document, 'elementFromPoint');
    fromPoint.mockReturnValue(heading);
    window.dispatchEvent(new Event('resize'));
    await nextFrame();
    expect(box('selected').hasAttribute('data-visible')).toBe(true);

    // An open menu now sits on top of the heading.
    fromPoint.mockReturnValue(menu);
    document.dispatchEvent(new Event('transitionend'));
    await nextFrame();
    expect(box('selected').hasAttribute('data-visible')).toBe(false);
  });

  it('cuts a layer covering part of the element out of its outline', async () => {
    const heading = tagged('title');
    rect(heading);
    // A dropdown panel over the left half of the heading (40..340 x 100..132),
    // overflowing the header it opens from.
    const header = document.createElement('header');
    const menu = document.createElement('div');
    const item = document.createElement('a');
    menu.appendChild(item);
    header.appendChild(menu);
    document.body.appendChild(header);
    vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 1000, 60),
    );
    vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(20, 40, 160, 200),
    );
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(30, 100, 140, 20),
    );
    vi.spyOn(document, 'elementFromPoint').mockImplementation((x) =>
      x < 180 ? item : heading,
    );
    editor.start();
    heading.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    await nextFrame();

    const selected = box('selected');
    expect(selected.hasAttribute('data-visible')).toBe(true);
    // The box sits at (37, 97); the menu panel is cut out in its coordinates.
    expect(selected.style.clipPath).toContain(
      '-14px -54px, 146px -54px, 146px 146px, -14px 146px',
    );
    expect(selected.hasAttribute('data-label-covered')).toBe(true);

    // The menu closes: the full outline and its label come back.
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(heading);
    window.dispatchEvent(new Event('resize'));
    await nextFrame();
    expect(selected.style.clipPath).toBe('');
    expect(selected.hasAttribute('data-label-covered')).toBe(false);
  });

  describe('linked and unrelated items', () => {
    function item(field: string, id: string, tag = 'p'): HTMLElement {
      const el = tagged(field, tag);
      el.setAttribute('data-prepr-id', id);
      return el;
    }

    it('outlines a linked item and names the field that links it', async () => {
      const name = item('name', 'person-1');
      rect(name);
      editor.start();
      editor.setCurrentItem('item-1', [{ id: 'person-1', field: 'author' }]);

      name.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();

      expect(box('hover').getAttribute('data-item-kind')).toBe('referenced');
      expect(box('hover').textContent).toBe('Author › Name · linked item');
    });

    it('sends the referencing field on click and does not select the linked item', async () => {
      const name = item('name', 'person-1');
      rect(name);
      editor.start();
      editor.setCurrentItem('item-1', [{ id: 'person-1', field: 'author' }]);

      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      });
      name.dispatchEvent(click);
      await nextFrame();

      expect(click.defaultPrevented).toBe(true);
      expect(onEdit).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'person-1',
          field: 'name',
          referenceField: 'author',
        }),
      );
      expect(box('selected').hasAttribute('data-visible')).toBe(false);
    });

    it('treats content nested in a data-prepr-reference container as that linked item', async () => {
      const container = document.createElement('section');
      container.setAttribute('data-prepr-reference', 'personalization-1');
      document.body.appendChild(container);
      const label = item('label', 'tabs-1');
      container.appendChild(label);
      rect(label);
      editor.start();
      editor.setCurrentItem('item-1', [
        { id: 'personalization-1', field: 'sections' },
      ]);

      label.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();
      expect(box('hover').getAttribute('data-item-kind')).toBe('referenced');

      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      });
      label.dispatchEvent(click);
      await nextFrame();
      expect(onEdit).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'personalization-1',
          referenceField: 'sections',
        }),
      );
    });

    it('ignores a data-prepr-reference container the editor does not list', async () => {
      const container = document.createElement('section');
      container.setAttribute('data-prepr-reference', 'unknown-1');
      document.body.appendChild(container);
      const label = item('label', 'tabs-1');
      container.appendChild(label);
      rect(label);
      editor.start();
      editor.setCurrentItem('item-1', [{ id: 'person-1', field: 'author' }]);

      label.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();
      expect(box('hover').getAttribute('data-item-kind')).toBe('other');
    });

    it('leaves unrelated content in site navigation alone: no outline, and its clicks reach the page', async () => {
      const menu = document.createElement('nav');
      document.body.appendChild(menu);
      const nav = item('label', 'navigation-1', 'a');
      menu.appendChild(nav);
      rect(nav);
      editor.start();
      editor.setCurrentItem('item-1', [{ id: 'person-1', field: 'author' }]);

      nav.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();
      expect(box('hover').hasAttribute('data-visible')).toBe(false);

      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      });
      nav.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
      expect(onEdit).not.toHaveBeenCalled();
    });

    it('updates the split when the reference list changes', async () => {
      const name = item('name', 'person-2');
      rect(name);
      editor.start();
      editor.setCurrentItem('item-1', []);
      editor.setReferences([{ id: 'person-2', field: 'reviewer' }]);

      name.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();
      expect(box('hover').textContent).toBe('Reviewer › Name · linked item');
    });
  });

  describe('unrelated items once the reference list is known', () => {
    function unrelated(field: string, id = 'news-3', tag = 'h3'): HTMLElement {
      const el = tagged(field, tag);
      el.setAttribute('data-prepr-id', id);
      rect(el);
      return el;
    }

    function inside(selector: string, el: HTMLElement): HTMLElement {
      const wrapper = document.createElement('div');
      wrapper.innerHTML = selector;
      const outer = wrapper.firstElementChild as HTMLElement;
      let innermost = outer;
      while (innermost.firstElementChild) {
        innermost = innermost.firstElementChild as HTMLElement;
      }
      innermost.appendChild(el);
      document.body.appendChild(outer);
      return outer;
    }

    function link(href: string): HTMLAnchorElement {
      const a = document.createElement('a');
      a.setAttribute('href', href);
      document.body.appendChild(a);
      return a;
    }

    async function hoverKind(el: HTMLElement): Promise<string | null> {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();
      await nextFrame();
      return box('hover').hasAttribute('data-visible')
        ? box('hover').getAttribute('data-item-kind')
        : null;
    }

    const click = (el: HTMLElement, init: MouseEventInit = {}): MouseEvent => {
      const event = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      el.dispatchEvent(event);
      return event;
    };

    beforeEach(() => {
      editor.stop();
      editor = createVisualEditor({ onEdit, onNavigationBlocked });
    });

    const onNavigationBlocked = vi.fn();
    afterEach(() => onNavigationBlocked.mockReset());

    function startWithReferences(): void {
      // Something of the open item is on screen, as on a real page.
      tagged('title', 'h1');
      editor.start();
      editor.setNavigationGuard(true);
      editor.setCurrentItem('item-1', [{ id: 'person-1', field: 'author' }]);
    }

    it('outlines an item that is neither open nor linked muted, labelled as another item', async () => {
      const title = unrelated('title');
      startWithReferences();

      expect(await hoverKind(title)).toBe('other');
      expect(box('hover').textContent).toBe('Title · other item');
    });

    it('requests the edit of that item on click without following its link or selecting it', async () => {
      const card = link('/news/launch');
      const title = unrelated('title');
      card.appendChild(title);
      const pageHandler = vi.fn();
      document.addEventListener('click', pageHandler);
      startWithReferences();

      const event = click(title);
      await nextFrame();

      expect(event.defaultPrevented).toBe(true);
      expect(pageHandler).not.toHaveBeenCalled();
      expect(onNavigationBlocked).not.toHaveBeenCalled();
      expect(onEdit).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'news-3',
          field: 'title',
          linkHref: `${window.location.origin}/news/launch`,
        }),
      );
      expect(box('selected').hasAttribute('data-visible')).toBe(false);
      document.removeEventListener('click', pageHandler);
    });

    it('sends no link for a click outside a link, or on a javascript: link', () => {
      const plain = unrelated('title');
      const scripted = link('javascript:alert(1)');
      const inScript = unrelated('summary', 'news-4', 'p');
      scripted.appendChild(inScript);
      startWithReferences();

      click(plain);
      click(inScript);

      expect(onEdit).toHaveBeenCalledTimes(2);
      for (const [payload] of onEdit.mock.calls) {
        expect(payload).not.toHaveProperty('linkHref');
      }
    });

    it('lets Ctrl/Cmd/Shift-clicks through to open the link in a new tab, and Alt-clicks follow it', () => {
      const card = link('/news/launch');
      const title = unrelated('title');
      card.appendChild(title);
      startWithReferences();

      for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
        expect(click(title, { [modifier]: true }).defaultPrevented).toBe(false);
      }
      expect(onEdit).not.toHaveBeenCalled();
    });

    it('keeps a linked item linked', async () => {
      const name = unrelated('name', 'person-1', 'p');
      startWithReferences();

      expect(await hoverKind(name)).toBe('referenced');
    });

    it.each([
      ['<header></header>'],
      ['<footer></footer>'],
      ['<nav></nav>'],
      ['<div role="banner"></div>'],
      ['<div role="contentinfo"></div>'],
      ['<div role="navigation"></div>'],
    ])('leaves site chrome alone: %s', async (chrome) => {
      const label = unrelated('label', 'menu-1', 'a');
      label.setAttribute('href', '/pricing');
      inside(chrome, label);
      startWithReferences();

      expect(await hoverKind(label)).toBeNull();
      const event = click(label);
      expect(onEdit).not.toHaveBeenCalled();
      // The link click goes to the navigation guard, as for any page link.
      expect(event.defaultPrevented).toBe(true);
      expect(onNavigationBlocked).toHaveBeenCalledWith(
        `${window.location.origin}/pricing`,
      );
    });

    it('outlines the header of a card, which is not site chrome', async () => {
      const title = unrelated('title');
      inside('<article><header></header></article>', title);
      startWithReferences();

      expect(await hoverKind(title)).toBe('other');
    });

    it('stays quiet under data-prepr-other-item="off"', async () => {
      const title = unrelated('title');
      inside(
        '<section data-prepr-other-item="off"><div></div></section>',
        title,
      );
      startWithReferences();

      expect(await hoverKind(title)).toBeNull();
      click(title);
      expect(onEdit).not.toHaveBeenCalled();
    });

    it('outlines site chrome under data-prepr-other-item="on"', async () => {
      const title = unrelated('title');
      inside('<footer><div data-prepr-other-item="on"></div></footer>', title);
      startWithReferences();

      expect(await hoverKind(title)).toBe('other');
      click(title);
      expect(onEdit).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'news-3' }),
      );
    });

    it('lets the nearest data-prepr-other-item win', async () => {
      const title = unrelated('title');
      inside(
        '<div data-prepr-other-item="off"><nav data-prepr-other-item="on"></nav></div>',
        title,
      );
      startWithReferences();

      expect(await hoverKind(title)).toBe('other');
    });
  });

  describe('content of other items', () => {
    function otherItem(field: string): HTMLElement {
      const el = tagged(field);
      el.setAttribute('data-prepr-id', 'author-9');
      return el;
    }

    it('outlines another item muted and says so in the label', async () => {
      const name = otherItem('name');
      rect(name);
      editor.start();
      editor.setCurrentItem('item-1');

      name.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();

      expect(box('hover').getAttribute('data-item-kind')).toBe('other');
      expect(box('hover').textContent).toBe('Name · other item');
    });

    it('keeps the regular outline for the open item', async () => {
      const heading = tagged('title');
      rect(heading);
      editor.start();
      editor.setCurrentItem('item-1');

      heading.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();

      expect(box('hover').getAttribute('data-item-kind')).toBe('current');
      expect(box('hover').textContent).toBe('Title');
    });

    it('treats everything as the open item until the editor names one', async () => {
      const name = otherItem('name');
      rect(name);
      editor.start();

      name.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();

      expect(box('hover').getAttribute('data-item-kind')).toBe('current');
      name.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
      await nextFrame();
      expect(box('selected').hasAttribute('data-visible')).toBe(true);
    });

    it('requests the edit on click without selecting the other item', async () => {
      const name = otherItem('name');
      rect(name);
      editor.start();
      editor.setCurrentItem('item-1');

      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      });
      name.dispatchEvent(click);
      await nextFrame();

      expect(click.defaultPrevented).toBe(true);
      expect(onEdit).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'author-9', field: 'name' }),
      );
      expect(box('selected').hasAttribute('data-visible')).toBe(false);
    });

    it('focusField scrolls to another item but does not select it', async () => {
      const name = otherItem('name');
      rect(name);
      const scroll = vi.fn();
      name.scrollIntoView = scroll;
      editor.start();
      editor.setCurrentItem('item-1');

      await expect(
        editor.focusField({ field: 'name', id: 'author-9' }),
      ).resolves.toBe(true);
      await nextFrame();

      expect(window.scrollTo).toHaveBeenCalled();
      expect(box('selected').hasAttribute('data-visible')).toBe(false);
    });
  });

  it('focusField scrolls only this window, never the editor page around the iframe', async () => {
    const heading = tagged('title');
    rect(heading);
    heading.scrollIntoView = vi.fn();
    editor.start();

    await editor.focusField({ field: 'title' });

    expect(heading.scrollIntoView).not.toHaveBeenCalled();
    expect(window.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: 'smooth' }),
    );
  });

  it('clears the selection when clicking beside it, and lets that click through', async () => {
    const heading = tagged('title');
    rect(heading);
    const plain = document.createElement('p');
    document.body.appendChild(plain);
    editor.start();

    heading.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    await nextFrame();
    expect(box('selected').hasAttribute('data-visible')).toBe(true);

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    plain.dispatchEvent(click);
    await nextFrame();

    expect(click.defaultPrevented).toBe(false);
    expect(box('selected').hasAttribute('data-visible')).toBe(false);
  });

  describe('label language', () => {
    function item(field: string, id: string): HTMLElement {
      const el = tagged(field, 'p');
      el.setAttribute('data-prepr-id', id);
      rect(el);
      return el;
    }

    async function hover(el: HTMLElement): Promise<string | null> {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
      await nextFrame();
      return box('hover').textContent;
    }

    it('labels linked and other items in English by default', async () => {
      const linked = item('name', 'person-1');
      const other = item('title', 'author-9');
      editor.start();
      editor.setCurrentItem('item-1');

      expect(await hover(other)).toBe('Title · other item');
      editor.setReferences([{ id: 'person-1', field: 'author' }]);
      expect(await hover(linked)).toBe('Author › Name · linked item');
    });

    it('labels in the language set with setLocale, keeping field names as they are', async () => {
      const linked = item('name', 'person-1');
      const other = item('title', 'author-9');
      const fallback = item('', 'item-1');
      editor.start();
      editor.setLocale('de');
      editor.setCurrentItem('item-1');

      expect(await hover(other)).toBe('Title · anderes Element');
      expect(await hover(fallback)).toBe('Bearbeiten');
      editor.setReferences([{ id: 'person-1', field: 'author' }]);
      expect(await hover(linked)).toBe('Author › Name · verknüpftes Element');
    });

    it('starts in the locale it was created with', async () => {
      editor.stop();
      editor = createVisualEditor({ onEdit, locale: 'nl' });
      const other = item('title', 'author-9');
      editor.start();
      editor.setCurrentItem('item-1');

      expect(await hover(other)).toBe('Title · ander item');
    });
  });

  it('moves a label inside its box when it would cover the neighbouring outline', async () => {
    const first = tagged('content.0', 'p');
    const second = tagged('content.1', 'p');
    vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(40, 100, 600, 32),
    );
    vi.spyOn(second, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(40, 140, 600, 60),
    );
    editor.start();

    second.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    first.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    await nextFrame();
    await nextFrame();

    expect(box('hover').hasAttribute('data-visible')).toBe(true);
    expect(box('selected').hasAttribute('data-label-inside')).toBe(true);
  });

  it("treats content of the open item's components as its own", async () => {
    const screenshot = tagged('screenshot', 'figure');
    screenshot.setAttribute('data-prepr-id', 'component-7');
    rect(screenshot);
    editor.start();
    editor.setCurrentItem('item-1', [], ['component-7']);

    screenshot.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true }),
    );
    await nextFrame();

    expect(box('hover').getAttribute('data-item-kind')).toBe('current');
    expect(box('hover').textContent).toBe('Screenshot');
  });

  it('keeps links on unrelated content from navigating the preview away', () => {
    document.body.innerHTML = '<h1 data-prepr-encoded>Post</h1>';
    const link = document.createElement('a');
    link.href = '/other-page';
    link.textContent = 'Pricing';
    document.body.appendChild(link);
    const pageHandler = vi.fn();
    link.addEventListener('click', pageHandler);
    editor.start();

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    // The page's own handlers still run (menus, tracking).
    expect(pageHandler).toHaveBeenCalled();

    const anchor = document.createElement('a');
    anchor.href = '#faq';
    document.body.appendChild(anchor);
    const inPage = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(inPage);
    expect(inPage.defaultPrevented).toBe(false);

    const alt = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      altKey: true,
    });
    link.dispatchEvent(alt);
    expect(alt.defaultPrevented).toBe(false);
  });

  describe('in the top layer', () => {
    // happy-dom has no popover API; these stand in for the browser's.
    let shown: Element[];

    beforeEach(() => {
      shown = [];
      const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
      proto.showPopover = function (this: HTMLElement) {
        shown.push(this);
        this.setAttribute('data-test-popover-open', '');
      };
      proto.hidePopover = function (this: HTMLElement) {
        this.removeAttribute('data-test-popover-open');
      };
    });

    afterEach(() => {
      const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
      delete proto.showPopover;
      delete proto.hidePopover;
    });

    const host = (): HTMLElement =>
      document.querySelector<HTMLElement>('prepr-visual-editor')!;

    it('shows its chrome as a manual popover, so modal dialogs cannot cover it', () => {
      editor.start();
      expect(host().getAttribute('popover')).toBe('manual');
      expect(shown).toEqual([host()]);
    });

    it('moves back on top when a dialog opens after it', async () => {
      editor.start();
      const dialog = document.createElement('dialog');
      document.body.appendChild(dialog);
      dialog.setAttribute('open', '');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(shown).toEqual([host(), host()]);
    });

    it('moves back on top when a popover opens after it, ignoring its own toggles', () => {
      editor.start();
      const popover = document.createElement('div');
      document.body.appendChild(popover);
      const toggle = (target: Element, newState: string): void => {
        const e = new Event('toggle');
        Object.assign(e, { newState });
        target.dispatchEvent(e);
      };
      toggle(popover, 'closed');
      toggle(host(), 'open');
      expect(shown).toHaveLength(1);
      toggle(popover, 'open');
      expect(shown).toHaveLength(2);
    });

    it('stops following the top layer once stopped', async () => {
      editor.start();
      editor.stop();
      const dialog = document.createElement('dialog');
      document.body.appendChild(dialog);
      dialog.setAttribute('open', '');
      document.dispatchEvent(new Event('fullscreenchange'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(shown).toHaveLength(1);
    });
  });

  describe('when content changes under an outline', () => {
    // A mutation is delivered as a microtask; the outline follows within two
    // frames (one to react, one to measure).
    const settle = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await nextFrame();
      await nextFrame();
    };

    const placeAt = (el: HTMLElement, top: number, height = 32): void => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(40, top, 300, height),
      );
    };

    const click = (el: HTMLElement): void => {
      el.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    };

    it('moves the selected outline when content added above shifts its field', async () => {
      const heading = tagged('title');
      placeAt(heading, 100);
      editor.start();
      click(heading);
      await settle();
      expect(box('selected').style.transform).toBe(
        'translate3d(34px, 94px, 0)',
      );

      placeAt(heading, 260);
      document.body.insertBefore(document.createElement('section'), heading);
      await settle();

      expect(box('selected').style.transform).toBe(
        'translate3d(34px, 254px, 0)',
      );
    });

    it('resizes the selected outline when its text grows', async () => {
      const heading = tagged('title');
      placeAt(heading, 100);
      editor.start();
      click(heading);
      await settle();

      placeAt(heading, 100, 96);
      heading.firstChild!.textContent = 'A much longer headline over lines';
      await settle();

      expect(box('selected').style.height).toBe('108px');
    });

    it('keeps the selection on a field whose element is re-rendered as another tag', async () => {
      const heading = tagged('content.headline');
      placeAt(heading, 100);
      editor.start();
      click(heading);
      await settle();

      heading.remove();
      const replacement = tagged('content.headline', 'h3');
      placeAt(replacement, 140, 24);
      await settle();

      const selected = box('selected');
      expect(selected.hasAttribute('data-visible')).toBe(true);
      expect(selected.style.transform).toBe('translate3d(34px, 134px, 0)');
      expect(selected.style.height).toBe('36px');
      expect(selected.textContent).toBe('Headline');
    });

    it('keeps a focused gallery image selected when the gallery re-renders', async () => {
      const urls = [
        'https://demo.stream.prepr.io/a1aaaaaaaaaa/w_800/one.jpg',
        'https://demo.stream.prepr.io/b2bbbbbbbbbb/w_800/two.jpg',
      ];
      const render = (top: number): HTMLImageElement[] =>
        urls.map((src, i) => {
          const img = document.createElement('img');
          img.setAttribute('src', src);
          document.body.appendChild(img);
          placeAt(img, top + i * 300, 200);
          return img;
        });
      const first = render(100);
      editor.start();
      editor.setCurrentItem('item-1');
      editor.setAssets(
        urls.map((url) => ({
          key: url.replace('w_800', '{format}'),
          field: 'gallery',
        })),
      );
      await editor.focusField({
        field: 'gallery',
        id: 'item-1',
        asset: urls[1],
      });
      await settle();
      expect(box('selected').style.transform).toBe(
        'translate3d(34px, 394px, 0)',
      );

      for (const img of first) img.remove();
      render(500);
      await settle();

      expect(box('selected').hasAttribute('data-visible')).toBe(true);
      expect(box('selected').style.transform).toBe(
        'translate3d(34px, 794px, 0)',
      );
    });

    it('hides the selection until the re-rendered element is tagged, then shows it again', async () => {
      const heading = tagged('content.headline');
      placeAt(heading, 100);
      editor.start();
      click(heading);
      await settle();

      heading.remove();
      const replacement = document.createElement('h3');
      replacement.textContent = 'Editable';
      document.body.appendChild(replacement);
      await settle();
      expect(box('selected').hasAttribute('data-visible')).toBe(false);

      placeAt(replacement, 140);
      replacement.setAttribute('data-prepr-id', 'item-1');
      replacement.setAttribute('data-prepr-field', 'content.headline');
      replacement.setAttribute('data-prepr-encoded', '');
      await settle();

      expect(box('selected').hasAttribute('data-visible')).toBe(true);
      expect(box('selected').style.transform).toBe(
        'translate3d(34px, 134px, 0)',
      );
    });

    it('does not bring back a selection that was cleared before the re-render', async () => {
      const heading = tagged('content.headline');
      placeAt(heading, 100);
      editor.start();
      click(heading);
      await settle();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

      heading.remove();
      placeAt(tagged('content.headline', 'h3'), 140);
      await settle();

      expect(box('selected').hasAttribute('data-visible')).toBe(false);
    });

    it('moves the hover outline onto the element that replaced the hovered one', async () => {
      const heading = tagged('content.headline');
      placeAt(heading, 100);
      editor.start();
      heading.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          clientX: 60,
          clientY: 110,
        }),
      );
      await settle();
      expect(box('hover').hasAttribute('data-visible')).toBe(true);

      heading.remove();
      const replacement = tagged('content.headline', 'h3');
      placeAt(replacement, 90, 40);
      vi.spyOn(document, 'elementFromPoint').mockReturnValue(replacement);
      await settle();

      expect(box('hover').hasAttribute('data-visible')).toBe(true);
      expect(box('hover').style.transform).toBe('translate3d(34px, 84px, 0)');
    });
  });
});
