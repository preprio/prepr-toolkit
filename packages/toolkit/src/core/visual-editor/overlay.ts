/**
 * The chrome of the in-editor visual editor: a hover box and a selected box,
 * each with a field label, drawn in a shadow root so the host page's CSS can
 * neither restyle nor be restyled by it.
 *
 * Boxes are `position: fixed` and moved with `transform`, so following an
 * element is a compositor-only update and gliding between elements is a CSS
 * transition. All layout reads happen in one animation frame per change.
 */

const HOST_TAG = 'prepr-visual-editor';

// While the page scrolls, the boxes must stay glued to their elements; a
// transition there reads as lag. Cleared this long after the last scroll.
const SCROLL_SETTLE_MS = 120;

// Room the label needs above a box before it flips inside it.
const LABEL_SPACE_PX = 22;

const BOX_PADDING_PX = 6;

// Gap between a box and the label above it; matches `.label` margin-bottom.
const LABEL_MARGIN_PX = 4;

// Where to hit-test a target for something drawn over it, as fractions of
// its box: the centre and four points inset from the corners.
const PROBE_POINTS: Array<[number, number]> = [
  [0.5, 0.5],
  [0.15, 0.2],
  [0.85, 0.2],
  [0.15, 0.8],
  [0.85, 0.8],
];

/**
 * Whether this browser can put the chrome in the top layer as a popover.
 * Without it the chrome stays in the page's own stacking order, under modal
 * dialogs, popovers and fullscreen elements.
 */
const supportsPopover = (): boolean =>
  typeof HTMLElement !== 'undefined' &&
  typeof HTMLElement.prototype.showPopover === 'function';

interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Whether `area` overlaps `rect` grown by the box padding. */
function overlapsBox(area: Area, rect: DOMRect): boolean {
  return (
    area.left < rect.right + BOX_PADDING_PX &&
    area.right > rect.left - BOX_PADDING_PX &&
    area.top < rect.bottom + BOX_PADDING_PX &&
    area.bottom > rect.top - BOX_PADDING_PX
  );
}

function overlaps(a: Area, b: Area): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

/**
 * The layer that `hit` belongs to, as seen from `target`: the outermost
 * ancestor of `hit` that does not contain `target` and still lies under the
 * probed point. For an open dropdown that is the menu panel, not the header
 * it overflows from.
 */
function coverOf(
  hit: Element,
  target: HTMLElement,
  x: number,
  y: number,
): Area {
  let cover: Area = hit.getBoundingClientRect();
  for (
    let el = hit.parentElement;
    el && !el.contains(target) && el !== document.body;
    el = el.parentElement
  ) {
    const r = el.getBoundingClientRect();
    if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) break;
    cover = r;
  }
  return cover;
}

/**
 * Merges overlapping areas into their bounding area, so they can be cut out
 * of a clip path with the even-odd rule without two cut-outs cancelling out.
 */
function mergeAreas(areas: Area[]): Area[] {
  const merged = areas.slice();
  for (let i = 0; i < merged.length; i++) {
    for (let j = i + 1; j < merged.length; j++) {
      if (!overlaps(merged[i], merged[j])) continue;
      merged[i] = {
        left: Math.min(merged[i].left, merged[j].left),
        top: Math.min(merged[i].top, merged[j].top),
        right: Math.max(merged[i].right, merged[j].right),
        bottom: Math.max(merged[i].bottom, merged[j].bottom),
      };
      merged.splice(j, 1);
      // The grown area may now overlap ones already passed.
      j = i;
    }
  }
  return merged;
}

/**
 * Hit-tests the probe points of `rect` that lie in the viewport and returns
 * the areas of whatever is drawn over `target` at those points (an open menu,
 * modal or sticky bar), so its outline can leave them uncovered. Returns
 * `null` when no probe point reaches `target` at all: it is hidden entirely.
 * The overlay itself has `pointer-events: none`, so hit-testing looks
 * straight through it.
 */
function findCovers(target: HTMLElement, rect: DOMRect): Area[] | null {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const covers: Area[] = [];
  const seen = new Set<Element>();
  let probed = false;
  let reached = false;
  for (const [fx, fy] of PROBE_POINTS) {
    const x = rect.left + rect.width * fx;
    const y = rect.top + rect.height * fy;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    probed = true;
    const hit = document.elementFromPoint(x, y);
    // No answer (no layout engine) is not evidence of a cover.
    if (!hit || hit === target || target.contains(hit)) {
      reached = true;
      continue;
    }
    if (seen.has(hit)) continue;
    seen.add(hit);
    // A cover already found may contain this point too.
    if (
      covers.some(
        (c) => x >= c.left && x < c.right && y >= c.top && y < c.bottom,
      )
    ) {
      continue;
    }
    covers.push(coverOf(hit, target, x, y));
  }
  // Entirely off screen: nothing to hide it behind.
  if (!probed) return [];
  return reached ? mergeAreas(covers) : null;
}

/**
 * A `clip-path` for a box at (`x`, `y`) in the viewport that keeps
 * everything, label and shadow included, except the `covers`.
 */
function clipPath(x: number, y: number, covers: Area[]): string {
  const far = 1e5;
  const points = [
    `${-far}px ${-far}px`,
    `${far}px ${-far}px`,
    `${far}px ${far}px`,
    `${-far}px ${far}px`,
    `${-far}px ${-far}px`,
  ];
  for (const c of covers) {
    const l = c.left - x;
    const t = c.top - y;
    const r = c.right - x;
    const b = c.bottom - y;
    // Each cut-out starts and ends at the outer path's first corner; the
    // connecting edges are walked twice and enclose nothing.
    points.push(
      `${l}px ${t}px`,
      `${r}px ${t}px`,
      `${r}px ${b}px`,
      `${l}px ${b}px`,
      `${l}px ${t}px`,
      `${-far}px ${-far}px`,
    );
  }
  return `polygon(evenodd, ${points.join(', ')})`;
}

interface Measurement {
  rect: DOMRect;
  covers: Area[];
  labelWidth: number;
  labelHeight: number;
}

const STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483646;
  contain: strict;
}
.box {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  border-radius: 6px;
  opacity: 0;
  will-change: transform, width, height;
  transition:
    transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1),
    width 180ms cubic-bezier(0.2, 0.8, 0.2, 1),
    height 180ms cubic-bezier(0.2, 0.8, 0.2, 1),
    opacity 140ms ease;
}
.box[data-visible] { opacity: 1; }
.box[data-instant], :host([data-scrolling]) .box {
  transition: opacity 140ms ease;
}
.hover {
  border: 1.5px solid rgba(79, 70, 229, 0.9);
  background: rgba(79, 70, 229, 0.06);
}
.selected {
  border: 2px solid #4f46e5;
  box-shadow: 0 0 0 4px rgba(79, 70, 229, 0.18);
}
.label {
  position: absolute;
  left: -2px;
  bottom: 100%;
  margin-bottom: 4px;
  padding: 3px 7px;
  border-radius: 5px;
  background: #4f46e5;
  color: #fff;
  font: 500 11px/1.3 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  letter-spacing: 0.01em;
  white-space: nowrap;
  display: flex;
  max-width: 240px;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.25);
}
.text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hover .label { background: rgba(79, 70, 229, 0.92); }
/* Content of another item than the one open in the editor: still clickable,
   but visibly not part of the item being edited. */
.hover[data-item-kind='other'] {
  border: 1.5px dashed #a5b4fc;
  background: rgba(100, 116, 139, 0.05);
}
.hover[data-item-kind='other'] .label { background: #64748b; }
.hover[data-item-kind='referenced'] {
  border: 1.5px solid #a5b4fc;
  background: rgba(79, 70, 229, 0.03);
}
.hover[data-item-kind='referenced'] .label { background: #818cf8; }
.box[data-label-covered] .label { visibility: hidden; }
.box[data-label-inside] .label {
  bottom: auto;
  top: 2px;
  left: 2px;
  margin: 0;
}
/* A clickable hover label (edit mode on the live site). Only while shown, so
   a fading box never leaves an invisible click target behind. */
:host([data-label-action]) .hover[data-visible] .label {
  pointer-events: auto;
  cursor: pointer;
}
:host([data-label-action]) .hover .label::after {
  content: '\\2197';
  margin-left: 5px;
}
:host([data-label-action]) .hover .label:hover { background: #4338ca; }
/* Bridges the gap between the label and its element, so the pointer can
   travel from one to the other without the hover ending on the way. */
:host([data-label-action]) .hover .label::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: ${LABEL_MARGIN_PX + BOX_PADDING_PX + 2}px;
}
@media (prefers-reduced-motion: reduce) {
  .box { transition: opacity 80ms linear; }
}
`;

/**
 * How the hovered element relates to the item open in the editor:
 * its own content, content of an item it references, or another item when
 * the editor did not say which items are referenced.
 */
export type ItemKind = 'current' | 'referenced' | 'other';

export interface HoverOptions {
  kind?: ItemKind;
}

interface Box {
  root: HTMLDivElement;
  label: HTMLDivElement;
  text: HTMLSpanElement;
  target: HTMLElement | null;
}

export interface VisualEditorOverlayOptions {
  /**
   * Makes the hover label a button that calls this with the hovered element.
   * Without it the chrome never takes a pointer event.
   */
  onLabelClick?: (target: HTMLElement) => void;
}

export class VisualEditorOverlay {
  private readonly onLabelClick: ((target: HTMLElement) => void) | undefined;
  private host: HTMLElement | null = null;
  private hoverBox: Box | null = null;
  private selectedBox: Box | null = null;
  private frame: number | null = null;
  private scrollTimeout: ReturnType<typeof setTimeout> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private dialogObserver: MutationObserver | null = null;

  constructor(options: VisualEditorOverlayOptions = {}) {
    this.onLabelClick = options.onLabelClick;
  }

  mount(): void {
    if (this.host) return;
    const host = document.createElement(HOST_TAG);
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    shadow.appendChild(style);
    this.hoverBox = this.createBox(shadow, 'hover');
    this.selectedBox = this.createBox(shadow, 'selected');
    const onLabelClick = this.onLabelClick;
    if (onLabelClick) {
      host.setAttribute('data-label-action', '');
      const hoverBox = this.hoverBox;
      hoverBox.label.addEventListener('click', () => {
        if (hoverBox.target) onLabelClick(hoverBox.target);
      });
    }
    // On <html>, not <body>: a transformed or filtered body would become the
    // containing block for `position: fixed` and drag the boxes with it.
    document.documentElement.appendChild(host);
    this.host = host;

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.schedule());
    }

    // A modal <dialog>, a popover or a fullscreen element is drawn in the
    // browser's top layer, above every z-index on the page, so outlines of
    // fields inside it would sit underneath it. As a manual popover the
    // chrome joins the top layer too; `showModal()` closes only `auto`
    // popovers, so opening a dialog leaves it open.
    if (supportsPopover()) {
      host.setAttribute('popover', 'manual');
      this.showInTopLayer();
      // The top layer stacks in opening order: whatever opens after the
      // chrome covers it, so it is shown again on top each time.
      document.addEventListener('toggle', this.handleToggle, { capture: true });
      document.addEventListener('fullscreenchange', this.handleTopLayerChange);
      if (typeof MutationObserver !== 'undefined') {
        // `showModal()` fires no `toggle` event in every browser, but always
        // sets `open`.
        this.dialogObserver = new MutationObserver((records) => {
          if (
            records.some(
              (r) =>
                r.target instanceof HTMLDialogElement &&
                r.target.hasAttribute('open'),
            )
          ) {
            this.handleTopLayerChange();
          }
        });
        this.dialogObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['open'],
          subtree: true,
        });
      }
    }
  }

  unmount(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    if (this.scrollTimeout) clearTimeout(this.scrollTimeout);
    this.frame = null;
    this.scrollTimeout = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.dialogObserver?.disconnect();
    this.dialogObserver = null;
    document.removeEventListener('toggle', this.handleToggle, {
      capture: true,
    });
    document.removeEventListener('fullscreenchange', this.handleTopLayerChange);
    this.host?.remove();
    this.host = null;
    this.hoverBox = null;
    this.selectedBox = null;
  }

  /**
   * Whether a pointer event target is this chrome: events from inside the
   * shadow root reach the page retargeted to its host.
   */
  owns(node: EventTarget | null): boolean {
    return node !== null && node === this.host;
  }

  getHoverTarget(): HTMLElement | null {
    return this.hoverBox?.target ?? null;
  }

  getSelectedTarget(): HTMLElement | null {
    return this.selectedBox?.target ?? null;
  }

  setHover(
    target: HTMLElement | null,
    label: string,
    options: HoverOptions = {},
  ): void {
    // Set before retargeting, so the box never paints one frame in the style
    // of the element it is leaving.
    if (target) {
      this.hoverBox?.root.setAttribute(
        'data-item-kind',
        options.kind ?? 'current',
      );
    }
    this.retarget(this.hoverBox, target, label);
  }

  setSelected(target: HTMLElement | null, label: string): void {
    this.retarget(this.selectedBox, target, label);
  }

  /** Call on every scroll; positions follow in the next frame, untransitioned. */
  onScroll(): void {
    if (!this.host) return;
    this.host.setAttribute('data-scrolling', '');
    if (this.scrollTimeout) clearTimeout(this.scrollTimeout);
    this.scrollTimeout = setTimeout(() => {
      this.host?.removeAttribute('data-scrolling');
      this.scrollTimeout = null;
    }, SCROLL_SETTLE_MS);
    this.schedule();
  }

  /** Re-measure both boxes in the next animation frame. */
  schedule(): void {
    if (this.frame !== null || !this.host) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.render();
    });
  }

  /** Shows the chrome as the topmost element of the top layer. */
  private showInTopLayer(): void {
    const host = this.host;
    if (!host) return;
    try {
      if (host.matches(':popover-open')) host.hidePopover();
      host.showPopover();
    } catch {
      // Not connected, or the browser refused: the chrome falls back to its
      // z-index in the page's stacking order.
    }
  }

  // Popover `toggle` events do not bubble, hence the capture listener.
  private readonly handleToggle = (e: Event): void => {
    if (e.target === this.host) return;
    if ((e as ToggleEvent).newState !== 'open') return;
    this.handleTopLayerChange();
  };

  private readonly handleTopLayerChange = (): void => {
    this.showInTopLayer();
    this.schedule();
  };

  private createBox(shadow: ShadowRoot, kind: string): Box {
    const root = document.createElement('div');
    root.className = `box ${kind}`;
    const label = document.createElement('div');
    label.className = 'label';
    const text = document.createElement('span');
    text.className = 'text';
    label.appendChild(text);
    root.appendChild(label);
    shadow.appendChild(root);
    return { root, label, text, target: null };
  }

  private retarget(
    box: Box | null,
    target: HTMLElement | null,
    label: string,
  ): void {
    if (!box || box.target === target) return;
    const previous = box.target;
    if (previous) this.resizeObserver?.unobserve(previous);
    box.target = target;
    if (target) {
      this.resizeObserver?.observe(target);
      box.text.textContent = label;
      // Appearing from nothing should not slide in from wherever the box was
      // last parked; only moves between visible targets animate.
      if (!box.root.hasAttribute('data-visible')) {
        box.root.setAttribute('data-instant', '');
      }
    }
    this.schedule();
  }

  private render(): void {
    // Both reads before any write, so one frame costs one layout.
    const hover = this.hoverBox ? this.measure(this.hoverBox) : null;
    const selected = this.selectedBox ? this.measure(this.selectedBox) : null;
    // Each box knows the other, so a label never lands on the neighbouring
    // outline (two adjacent paragraphs, one hovered and one selected).
    if (this.hoverBox) this.paint(this.hoverBox, hover, selected);
    if (this.selectedBox) this.paint(this.selectedBox, selected, hover);
  }

  private measure(box: Box): Measurement | null {
    const target = box.target;
    if (!target) return null;
    if (!target.isConnected) {
      this.resizeObserver?.unobserve(target);
      box.target = null;
      return null;
    }
    const rect = target.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    const covers = findCovers(target, rect);
    if (!covers) return null;
    return {
      rect,
      covers,
      labelWidth: covers.length ? box.label.offsetWidth : 0,
      labelHeight: covers.length ? box.label.offsetHeight : 0,
    };
  }

  private paint(
    box: Box,
    measurement: Measurement | null,
    other: Measurement | null = null,
  ): void {
    const root = box.root;
    if (!measurement) {
      root.removeAttribute('data-visible');
      return;
    }
    const { rect, covers } = measurement;
    const x = rect.left - BOX_PADDING_PX;
    const y = rect.top - BOX_PADDING_PX;
    // Label size is only measured when something covers the element; the
    // label never exceeds 240px, so that bounds the check otherwise.
    const labelAbove: Area = {
      left: x - 2,
      top: y - LABEL_SPACE_PX,
      right: x - 2 + (measurement.labelWidth || Math.min(240, rect.width)),
      bottom: y,
    };
    const labelInside =
      y < LABEL_SPACE_PX ||
      (other !== null &&
        other.rect !== rect &&
        overlapsBox(labelAbove, other.rect));
    root.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    root.style.width = `${rect.width + BOX_PADDING_PX * 2}px`;
    root.style.height = `${rect.height + BOX_PADDING_PX * 2}px`;
    root.toggleAttribute('data-label-inside', labelInside);
    // Leave whatever is drawn over the element on top of the outline, and
    // drop the label rather than show a clipped piece of it.
    root.style.clipPath = covers.length ? clipPath(x, y, covers) : '';
    const labelLeft = labelInside ? x + 2 : x - 2;
    const labelTop = labelInside
      ? y + 2
      : y - LABEL_MARGIN_PX - measurement.labelHeight;
    const label: Area = {
      left: labelLeft,
      top: labelTop,
      right: labelLeft + measurement.labelWidth,
      bottom: labelTop + measurement.labelHeight,
    };
    root.toggleAttribute(
      'data-label-covered',
      covers.some((c) => overlaps(c, label)),
    );

    if (root.hasAttribute('data-instant')) {
      root.setAttribute('data-visible', '');
      // Commit the untransitioned position before re-enabling transitions.
      requestAnimationFrame(() => root.removeAttribute('data-instant'));
      return;
    }
    root.setAttribute('data-visible', '');
  }
}
