import {
  ATTR_ENCODED,
  ATTR_FIELD,
  ATTR_HREF,
  ATTR_ID,
  ATTR_LOCALE,
} from '../constants';
import type { StegaDecodedData } from './clean';

// Single owner of the text-node walk + attribute-tagging contract shared by
// elements.ts and auto-clean.ts.

/**
 * `id`, `field`, and `locale` are parsed out of the edit URL, and are absent
 * when that URL did not carry them.
 */
export interface StegaEditPayload extends StegaDecodedData {
  id?: string;
  field?: string;
  locale?: string;
  /** Which list item inside the field value was clicked, when it was one. */
  block?: number;
  /**
   * For content of an item the open item links to: the open item's field
   * that holds the link, so the editor can focus it.
   */
  referenceField?: string;
  /**
   * The site's own id for this entry of a list-like field (a dynamic content
   * item's `_id`), from `data-prepr-entry-id`. Lets the editor find the entry
   * by id rather than by position.
   */
  entryId?: string;
  /**
   * For content of an item the open item does not link to: the absolute
   * `http(s)` URL of the link that was clicked, when the click landed in one
   * that leads to another page. The editor can offer to go there.
   */
  linkHref?: string;
}

const IGNORED_ANCESTORS = 'script, style, noscript';

/** Marks a `data-prepr-entry-id` the toolkit set from an edit link. */
const AUTO_ENTRY_ATTR = 'data-prepr-entry-auto';

/** Skip nodes under an ignored ancestor, and blank text. */
export function isIgnoredTextNode(node: Node): boolean {
  if (node.parentElement?.closest(IGNORED_ANCESTORS)) return true;
  return !node.textContent?.trim();
}

export function walkTextNodes(root: Node, visit: (node: Text) => void): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      isIgnoredTextNode(node)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  let node: Node | null;
  while ((node = walker.nextNode())) {
    visit(node as Text);
  }
}

/**
 * The element the overlay should attach to for a given encoded text node.
 *
 * Prefers the closest `[data-prepr-edit-target]` ancestor, which lets a site
 * carry the encoded payload in a visually hidden node while the outline and
 * click target land on the element a visitor can actually reach. Without that
 * opt-in the parent is used, and a parent that renders no box is rejected —
 * the overlay measures `getBoundingClientRect()` and hover resolves through
 * `closest()` from the moused-over element, so a hidden node would be tagged
 * but permanently uneditable.
 */
export function resolveEditTarget(node: Text): HTMLElement | null {
  const parent = node.parentElement;
  if (!parent) return null;

  const editTarget = parent.closest<HTMLElement>('[data-prepr-edit-target]');
  if (editTarget) return editTarget;

  return isRenderedElement(parent) ? parent : null;
}

/**
 * Whether an element generates a box that can be hovered and outlined.
 * `getClientRects()` is empty for anything with no layout box, which covers
 * `display:none` subtrees; `visibility:hidden` still produces a box, so the
 * computed style is checked as well.
 */
function isRenderedElement(element: HTMLElement): boolean {
  if (element.hidden) return false;
  if (element.getClientRects().length === 0) return false;

  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!style) return true;

  return style.visibility !== 'hidden' && style.display !== 'none';
}

/**
 * Pull the focus target out of an edit URL shaped
 * `<editor>/content/edit/<id>?field=<path>&locale=<locale>`. The editor needs
 * all three to open the right content item and put the cursor in the field the
 * visitor clicked.
 *
 * Never throws: the href arrives from decoded page content, and a value that
 * does not parse must still leave the element tagged and hoverable — it just
 * loses auto-focus.
 */
function parseEditHref(href: string): {
  id?: string;
  field?: string;
  locale?: string;
  entry?: string;
} {
  try {
    const url = new URL(href, window.location.origin);
    return {
      id: url.pathname.split('/').pop() || undefined,
      field: url.searchParams.get('field') || undefined,
      locale: url.searchParams.get('locale') || undefined,
      // Added by the toolkit's `annotateEditLinks`, not by Prepr.
      entry: url.searchParams.get('entry') || undefined,
    };
  } catch {
    return {};
  }
}

function setOrRemove(
  element: Element,
  name: string,
  value: string | undefined,
): void {
  if (value) {
    element.setAttribute(name, value);
  } else {
    element.removeAttribute(name);
  }
}

/**
 * Tag an element with the attributes the click-to-edit overlay looks for: the
 * encoded marker, the edit URL and its origin, and the content item id, field
 * path, and locale parsed out of that URL.
 *
 * Overwrites an earlier tag, and removes the parsed attributes a new href
 * does not carry — a re-clean after the href changed must not leave a stale
 * field path pointing the editor at the wrong field. Callers that must not
 * re-tag check `hasAttribute('data-prepr-encoded')` themselves.
 *
 * Never touches an element the site tagged itself with `previewAttrs`: its
 * target is deliberate, while encoded text inside it (a badge, a caption)
 * only names the field that text came from. Returns whether it tagged.
 *
 * When the href names no field, a value on the element's own
 * `data-prepr-edit-target` attribute (`data-prepr-edit-target="content"`) is
 * used as the field path. Some field types — rich text inside a dynamic
 * content field — are encoded without one, and only the site knows which
 * field it rendered them from. An empty value, `true` or `false` (any case)
 * is not a field path and is ignored: React renders a bare
 * `<div data-prepr-edit-target>` as `data-prepr-edit-target="true"`.
 */
export function tagEncodedElement(
  element: Element,
  decoded: StegaDecodedData,
): boolean {
  if (isSiteTagged(element)) return false;
  element.setAttribute(ATTR_ENCODED, '');
  element.setAttribute(ATTR_HREF, decoded.href);
  element.setAttribute('data-prepr-origin', decoded.origin);

  const { id, field, locale, entry } = parseEditHref(decoded.href);
  setOrRemove(element, ATTR_ID, id);
  const fieldHint = editTargetFieldHint(element);
  setOrRemove(element, ATTR_FIELD, field ?? fieldHint);
  setOrRemove(element, ATTR_LOCALE, locale);

  // The entry id from the link, unless the site set its own on the element.
  const siteEntry =
    element.hasAttribute('data-prepr-entry-id') &&
    !element.hasAttribute(AUTO_ENTRY_ATTR);
  if (!siteEntry) {
    setOrRemove(element, 'data-prepr-entry-id', entry);
    setOrRemove(element, AUTO_ENTRY_ATTR, entry && 'true');
  }
  return true;
}

/**
 * The field path a site wrote on `data-prepr-edit-target`, if any. JSX
 * frameworks serialize a bare boolean attribute as the string `true`, so
 * `true` and `false` mean "opted in" rather than naming a field.
 */
function editTargetFieldHint(element: Element): string | undefined {
  const value = element.getAttribute('data-prepr-edit-target')?.trim();
  if (!value || BOOLEAN_ATTR_VALUE.test(value)) return undefined;
  return value;
}

const BOOLEAN_ATTR_VALUE = /^(?:true|false)$/i;

/**
 * Tagged by the site (`previewAttrs`) rather than from an edit link: only
 * {@link tagEncodedElement} sets `data-prepr-href`.
 */
function isSiteTagged(element: Element): boolean {
  return element.hasAttribute(ATTR_ENCODED) && !element.hasAttribute(ATTR_HREF);
}

/**
 * The edit payload stored on an element by {@link tagEncodedElement}, read
 * back for a click or a field-focus request.
 */
export function readEditPayload(element: Element): StegaEditPayload {
  return {
    href: element.getAttribute(ATTR_HREF) ?? '',
    origin: element.getAttribute('data-prepr-origin') ?? '',
    id: element.getAttribute(ATTR_ID) ?? undefined,
    field: element.getAttribute(ATTR_FIELD) ?? undefined,
    locale: element.getAttribute(ATTR_LOCALE) ?? undefined,
    entryId: element.getAttribute('data-prepr-entry-id') || undefined,
  };
}
