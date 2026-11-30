import { render } from 'preact';

import {
  COOKIE_PREVIEW_MODE,
  COOKIE_SEGMENT,
  COOKIE_TOOLBAR_OPEN,
  COOKIE_VARIANT,
  PARAM_HIDE_BAR,
  SEGMENT_ALL_OTHER_USERS,
  TOOLBAR_TAG,
} from './constants';
import { getCookie } from './cookies';
import { resolveFeatures } from './features';
import { isLocale, t as translate, type Locale } from './i18n';
import { createIframeBridge } from './iframe-bridge';
import { createStegaAutoClean, type StegaAutoClean } from './stega/auto-clean';
import {
  createStegaController,
  scrollToField,
  stegaClean,
  type StegaEditPayload,
} from './stega';
import {
  createToolbarStore,
  type ToolbarState,
  type ToolbarStore,
} from './store';
import { createChangeHandler } from './toolbar-change-handler';
import type {
  PreprPreviewOptions,
  PreprSegment,
  PreprToolbarProps,
  PreprVariant,
} from './types';
import {
  definePreprToolbar,
  type PreprToolbarElement,
} from './ui/toolbar-element';
import { sharedState } from './shared-state';
import { createScopedLogger, initDebugLogger, sendPreprEvent } from './utils';
import { createVisualEditor, type VisualEditor } from './visual-editor';

const debug = createScopedLogger('create-preview');

/**
 * How the toolbar changes the URL when a segment or variant is picked. The
 * default does a full page load through `window.location`; pass the app's
 * router for a soft navigation.
 */
export interface PreprNavigationAdapter {
  /** Go to `url`, a path with query string on the current origin. */
  navigate(url: string): void;
  /** The current path including its query string. */
  currentPath(): string;
  /**
   * Refresh after a preview-mode toggle. Defaults to `window.location.reload()`;
   * SPA routers can pass a soft refresh like Next.js `router.refresh()`.
   */
  reload?(): void;
}

/** Arguments of `createPreprPreview`. */
export interface CreatePreprPreviewOptions {
  /**
   * Toolbar data. Optional: a headless preview (`ui: false`) that only wants
   * click-to-edit or scroll restore has no segment list to pass.
   */
  props?: PreprToolbarProps;
  options?: PreprPreviewOptions;
  /** Defaults to full page loads through `window.location`. */
  navigation?: PreprNavigationAdapter;
}

/** Handle on a running preview, returned by `createPreprPreview`. */
export interface PreprPreviewController {
  /** Removes the toolbar and every listener the preview added. */
  destroy(): void;
}

// Test-only seam: keeps the store reachable without hanging a `__store` field
// off PreprPreviewController, which would leak into dist/index.d.ts and
// consumer autocomplete.
const controllerStores = new WeakMap<PreprPreviewController, ToolbarStore>();

/** @internal */
export function getControllerStore(
  controller: PreprPreviewController,
): ToolbarStore | undefined {
  return controllerStores.get(controller);
}

function defaultNavigation(): PreprNavigationAdapter {
  return {
    navigate: (url) => window.location.assign(url),
    currentPath: () => window.location.pathname + window.location.search,
  };
}

/**
 * The CMS deep-link to open for a clicked field, or null if it is not safe.
 *
 * `href` arrives from stega-encoded page content and is read back off a
 * `data-prepr-href` DOM attribute, so it is neither trusted nor tamper-proof:
 * any script on the page can rewrite the attribute before the click. Handing
 * that to `window.open` unchecked lets a `javascript:` or `data:` URL execute
 * in the site's own origin.
 *
 * Only http(s) is allowed through. Relative hrefs resolve against the current
 * document, which is why a base is passed — `new URL` throws without one.
 *
 * @internal Exported for tests only; not re-exported from the package entry.
 */
export function safeEditUrl(href: string): string | null {
  try {
    const url = new URL(href, window.location.href);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

// "all_other_users" is synthetic — the API never returns it — so its name is
// the toolbar's to translate.
function buildSegments(
  data: readonly PreprSegment[],
  locale: Locale,
): PreprSegment[] {
  return [
    {
      _id: SEGMENT_ALL_OTHER_USERS,
      name: translate('adaptiveContent.allOtherUsers', locale),
    },
    ...data,
  ];
}

/** Explicit option wins; otherwise the first supported browser language; else 'en'. */
function resolveLocale(options?: PreprPreviewOptions): Locale {
  const explicit = options?.locale;
  if (isLocale(explicit)) return explicit;
  if (typeof navigator !== 'undefined') {
    const candidates =
      Array.isArray(navigator.languages) && navigator.languages.length
        ? navigator.languages
        : [navigator.language];
    const match = candidates
      .filter(Boolean)
      .map((l) => l.toLowerCase().split('-')[0])
      .find(isLocale);
    if (match) return match;
  }
  return 'en';
}

/**
 * Composition root for the Prepr preview runtime: hydrates state from props +
 * cookies, optionally mounts `<prepr-toolbar>`, and wires the collaborators —
 * the change handler (toolbar-change-handler.ts), the stega click-to-edit
 * controller, the auto-clean pass and the editor bridge (iframe-bridge.ts).
 *
 * Two independent axes control what runs:
 * - `options.features` — which features are active at all (segments, A/B,
 *   click-to-edit).
 * - `options.ui` — whether the visible toolbar is mounted. `ui: false` keeps
 *   every non-visual side effect wired, which is how a headless preview gets
 *   click-to-edit or editor scroll restore with no chrome of its own.
 */
export function createPreprPreview(
  opts: CreatePreprPreviewOptions = {},
): PreprPreviewController {
  const { props, options } = opts;
  const navigation = opts.navigation ?? defaultNavigation();

  initDebugLogger(options?.debug ?? false);

  const noop = (): PreprPreviewController => ({ destroy: () => {} });

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return noop();
  }

  // Live preview announces strict mode to the editor in `live_ready`. It may
  // already have done so from another entry point before this toolbar was
  // created, so announce again when the earlier message lacked it.
  // Set only when this preview turned strict mode on, so `destroy()` leaves it
  // alone when another toolbar on the page turned it on first.
  let setStrictMode = false;
  if (options?.strictMode) {
    const shared = sharedState();
    setStrictMode = !shared.strictMode;
    shared.strictMode = true;
    if (shared.liveAnnouncedStrict === false) {
      sendPreprEvent(
        'live_ready',
        { strictMode: true },
        { allowUntrustedTarget: true },
      );
      shared.liveAnnouncedStrict = true;
    }
  }

  const isIframe = window.parent !== window;
  const search = new URLSearchParams(window.location.search);
  const hideBar = search.get(PARAM_HIDE_BAR) === 'true';

  if (hideBar) {
    debug.log(`${PARAM_HIDE_BAR}=true — no visible toolbar`);
  }

  // The single place chrome is decided. Three independent reasons to skip it:
  // the consumer opted out, the editor owns the chrome inside its iframe, or
  // the URL asked for a bare preview. Every non-visual side effect below stays
  // wired in all three cases — the scroll position the editor restores travels
  // over the same bridge.
  const mountUi = (options?.ui ?? true) && !isIframe && !hideBar;

  const locale = resolveLocale(options);
  const features = resolveFeatures(options?.features);

  // Props win; persisted cookies fill the gaps. A disabled feature seeds empty
  // rather than reading its cookie at all, so a stale value left over from
  // before it was turned off cannot resurrect it.
  const previewMode = getCookie(COOKIE_PREVIEW_MODE) === 'true';
  const toolbarOpen = getCookie(COOKIE_TOOLBAR_OPEN) === 'true';
  const cookieSegment = features.segments ? getCookie(COOKIE_SEGMENT) : null;
  const cookieVariant = features.abTesting ? getCookie(COOKIE_VARIANT) : null;
  const rawVariant = features.abTesting
    ? (props?.activeVariant ?? cookieVariant)
    : null;
  const selectedVariant: PreprVariant | null =
    rawVariant === 'A' || rawVariant === 'B' ? rawVariant : null;

  const store = createToolbarStore({
    locale,
    features,
    segments: features.segments
      ? buildSegments(props?.segments ?? props?.data ?? [], locale)
      : [],
    selectedSegment: features.segments
      ? (props?.activeSegment ?? cookieSegment ?? null)
      : null,
    selectedVariant,
    previewMode,
    toolbarOpen,
    isIframe,
  });

  // --- Element mount -------------------------------------------------------
  let el: PreprToolbarElement | null = null;
  if (mountUi) {
    definePreprToolbar();
    el = document.createElement(TOOLBAR_TAG) as PreprToolbarElement;
    document.body.appendChild(el);
    el.connect(store, (key) => translate(key, locale));
  }

  // --- Stega controllers ---------------------------------------------------
  // `features.editMode` gates the site's OWN click-to-edit. Inside the editor's
  // iframe the CMS drives edit mode over `prepr:initVE`, so the machinery stays
  // wired there regardless of config — see the JSDoc on PreprFeatures.editMode.
  const editingEnabled = features.editMode || isIframe;

  // Shared by both editing surfaces below.
  const onEdit = ({
    href,
    id,
    field,
    locale: contentLocale,
    block,
    entryId,
    referenceField,
    linkHref,
  }: StegaEditPayload) => {
    // Validated even though only the standalone branch opens the URL: a
    // href the browser would refuse is a malformed payload, and must not
    // become a field-focus request either.
    const safeHref = href ? safeEditUrl(href) : null;
    if (href && !safeHref) {
      debug.warn('ignored edit request with unsupported href scheme');
      return;
    }
    if (isIframe) {
      // The editor resolves the content item itself, so only the focus
      // target crosses the bridge — no edit href or origin. `linkHref` is
      // the page link a click on another item's content landed in.
      sendPreprEvent('field_edit_requested', {
        id,
        field,
        locale: contentLocale,
        ...(block !== undefined && { block }),
        ...(entryId && { entryId }),
        ...(referenceField && { referenceField }),
        ...(linkHref && { linkHref }),
      });
    } else if (safeHref) {
      // `noopener` — without it the opened tab keeps a live `window.opener`
      // handle back to this page.
      window.open(safeHref, '_blank', 'noopener,noreferrer');
    }
  };

  // Inside the editor iframe the page becomes the editing surface: hover
  // outlines, click-to-select and selection driven by the editor's field
  // focus. Standalone previews in edit mode mark editable elements and link
  // the hovered one to the CMS, or offer bare click-to-edit when no UI is
  // mounted.
  const visualEditor: VisualEditor | null = isIframe
    ? createVisualEditor({
        onEdit,
        locale,
        onNavigationBlocked: (href) =>
          sendPreprEvent('navigation_blocked', { href }),
      })
    : null;

  const stega =
    visualEditor ??
    createStegaController({
      // The edit-mode marks and hover label are chrome, so they follow the
      // same decision as the bar: unwanted in a headless preview that asked
      // for no UI.
      tooltip: mountUi,
      onEdit,
      locale,
    });

  // Unconditional: stega characters only exist when the server already
  // fetched preview (encoded) content, so their presence — not the preview
  // cookie — is the signal. Outside preview the scan finds nothing and the
  // observer never matches, so this is free in production. Gating this on
  // previewMode left the editor iframe (edit mode via `prepr:initVE`, cookie
  // dropped cross-site) tagged but never stripped.
  const autoClean: StegaAutoClean = createStegaAutoClean({
    enabled: options?.autoClean,
  });
  autoClean.start();

  // --- Subscriptions (side effects) ----------------------------------------
  const handleChange = createChangeHandler({
    store,
    features,
    editingEnabled,
    navigate: (url) => navigation.navigate(url),
    currentPath: () => navigation.currentPath(),
    reload: navigation.reload ?? (() => window.location.reload()),
    stega,
  });

  let prev: ToolbarState = store.get();

  // Advance `prev` BEFORE running the handlers: a nested `store.set` from
  // inside handleChange must diff against the state it actually mutated, and
  // the outer call must not clobber `prev` back to a stale snapshot afterwards.
  const unsubscribe = store.subscribe((state) => {
    const before = prev;
    prev = state;
    handleChange(before, state);
  });

  // --- Iframe messaging -----------------------------------------------------
  const bridge = createIframeBridge(store, {
    allowedEditorOrigins: options?.allowedEditorOrigins,
    onHandshake: ({
      itemId,
      referencedIds,
      componentIds,
      uiLocale,
      navigationGuard,
      assets,
    }) => {
      // The labels are part of the editor's interface, so they follow its
      // language over the site's `locale` option.
      if (uiLocale) visualEditor?.setLocale(uiLocale);
      visualEditor?.setCurrentItem(itemId ?? null, referencedIds, componentIds);
      visualEditor?.setNavigationGuard(navigationGuard === true);
      if (assets) visualEditor?.setAssets(assets);
    },
    onAssets: (assets) => visualEditor?.setAssets(assets),
    onAllowNavigation: (href) => visualEditor?.allowNavigation(href),
    onItemChanged: () => visualEditor?.itemSaved(),
    onReferences: (referencedIds, componentIds) =>
      visualEditor?.setReferences(referencedIds, componentIds),
    // The editor selecting a field scrolls the matching element into view. The
    // lookup relies on the attributes the stega scan writes, so it finds
    // nothing until encoded content has been tagged.
    onScrollToField: ({ field, id, block, entryId, fieldById, asset }) => {
      if (visualEditor) {
        void visualEditor.focusField({
          field,
          id,
          block,
          entryId,
          fieldById,
          asset,
        });
        return;
      }
      if (!scrollToField({ field, id })) {
        debug.log('no element on this page renders field', field);
      }
    },
  });

  // Mount-time scroll handshake. Fired even outside an iframe, with the
  // `{ value: 0 }` payload the editor expects. Runs before `bridge.start()`,
  // so no trusted origin exists yet — allowed to broadcast because the
  // constant `{ value: 0 }` carries no content data, same as `loaded`.
  sendPreprEvent(
    'getScrollPosition',
    { value: 0 },
    {
      allowUntrustedTarget: true,
    },
  );

  if (isIframe) {
    bridge.start();
  }

  // --- Teardown ------------------------------------------------------------
  function destroy(): void {
    unsubscribe();
    stega.stop();
    autoClean.stop();
    if (isIframe) {
      bridge.stop();
    }
    // Unmounting runs the panel's cleanup; removing the element alone keeps
    // the rendered tree and its listeners alive.
    if (el?.shadowRoot) render(null, el.shadowRoot);
    el?.remove();
    // Strict mode is shared with live preview on the page; a preview created
    // later without `strictMode` must not inherit it from this one.
    if (setStrictMode) sharedState().strictMode = false;
    debug.log('preview destroyed');
  }

  const controller: PreprPreviewController = { destroy };
  controllerStores.set(controller, store);
  return controller;
}

export { stegaClean };
