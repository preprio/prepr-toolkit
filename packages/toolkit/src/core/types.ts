import type { Locale } from './i18n';

/** A segment from Prepr, as listed in the toolbar's segment picker. */
export interface PreprSegment {
  readonly _id: string;
  readonly name: string;
}

/**
 * Per-feature config. `false` is shorthand for `{ enabled: false }`; the object
 * form leaves room for per-feature options later without a breaking change.
 */
export type PreprFeatureConfig = boolean | { enabled?: boolean };

/** Toolkit features a consumer can turn off. Omitted keys stay enabled. */
export interface PreprFeatures {
  /** Segment picker, `Prepr-Segments` header and its cookie/query param. */
  segments?: PreprFeatureConfig;
  /** A/B variant switch, `Prepr-ABtesting` header and its cookie/query param. */
  abTesting?: PreprFeatureConfig;
  /**
   * The site's own click-to-edit: the toolbar's Edit mode control, the stega
   * tooltip/overlay and the close-edit pill.
   *
   * NOT a security control, and NOT the Prepr editor's live preview. When the
   * site is framed by the editor, `prepr:initVE` still activates edit mode —
   * that is the CMS operating inside its own iframe, not an affordance offered
   * to visitors. See iframe-bridge.ts.
   */
  editMode?: PreprFeatureConfig;
}

/** `PreprFeatures` with every key resolved to a boolean. */
export interface ResolvedPreprFeatures {
  readonly segments: boolean;
  readonly abTesting: boolean;
  readonly editMode: boolean;
}

/** Options shared by the toolbar and the preview runtime. */
export interface PreprToolbarOptions {
  /** Log what the toolkit does to the browser console. Default `false`. */
  debug?: boolean;
  /**
   * Language of the toolbar and the visual editor labels. Defaults to the
   * first supported browser language, then English.
   */
  locale?: Locale;
  /** Disable features app-wide. Pass the same object to the middleware. */
  features?: PreprFeatures;
}

/**
 * Options for the preview runtime. Two independent axes: `features` decides
 * *what runs*, `ui` decides *whether the toolbar is visible*.
 */
export interface PreprPreviewOptions extends PreprToolbarOptions {
  /**
   * Mount the visible `<prepr-toolbar>` element. Default `true`.
   *
   * `false` keeps every non-visual side effect wired — click-to-edit, the
   * editor bridge, scroll restore, cookies and headers — with no chrome of its
   * own. That is how a site gets live editing, or editor scroll restore, while
   * rendering its own UI instead of the bar.
   *
   * Edit mode is turned on by the Prepr editor or by the toolbar's Edit mode
   * control. Outside the editor, a preview without the bar cannot enter edit
   * mode, so click-to-edit only works inside the editor.
   *
   * Already implied inside the editor's iframe (the CMS owns the chrome there)
   * and by `?prepr_hide_bar=true`, so this option is for consumers who want a
   * headless preview by their own choice.
   */
  ui?: boolean;
  /**
   * Replace the `*.prepr.io` editor-origin wildcard with an exact list, e.g.
   * `['http://acme.localhost:8000']`. Intended for self-hosted or locally run
   * editors; when set, the wildcard no longer applies. Entries are compared to
   * the editor's origin exactly: scheme, host and port.
   *
   * `['*']` accepts any editor origin. Use it for development only: any page
   * that frames the preview can then switch on preview and edit mode and
   * receives the field-edit events, which carry content item ids.
   */
  allowedEditorOrigins?: string[];
  /**
   * Set when your preview token uses GraphQL strict mode, where required
   * fields are never null. The editor then holds back new entries until
   * their required fields are filled, and never sends a cleared required
   * field as null. Applies to live preview on the same page as well, so the
   * live preview helpers do not need their own `strictMode`.
   */
  strictMode?: boolean;
  /**
   * Strip the invisible stega characters out of visible text at runtime.
   * Default `true`.
   *
   * Preview content carries an encoded payload inside the text itself. Left in
   * place it is invisible but real: it inflates `String.length`, breaks text
   * measurement and truncation, and is announced by screen readers.
   *
   * Set `false` only when the site already strips the characters itself — for
   * example by passing every field through `stegaClean` as it renders.
   * Click-to-edit is unaffected either way: elements are still tagged from the
   * payload, so the overlay keeps working.
   */
  autoClean?: boolean;
}

/**
 * The data the toolbar shows. `getToolbarProps` builds it on the server from
 * the request headers.
 */
export interface PreprToolbarProps {
  /**
   * Server-resolved active segment. Optional: omit it with `segments`
   * disabled, where there is nothing to resolve. When enabled and omitted,
   * the persisted cookie is used.
   */
  readonly activeSegment?: string | null;
  /**
   * Server-resolved active A/B variant. Optional: omit it with `abTesting`
   * disabled, where there is nothing to resolve. When enabled and omitted,
   * the persisted cookie is used.
   */
  readonly activeVariant?: string | null;
  /** Available segments to personalize on. */
  readonly segments?: readonly PreprSegment[];
  /** @deprecated Alias for `segments`. */
  readonly data?: readonly PreprSegment[];
}

/**
 * Prop type for the framework `<PreprToolbar>` components: the toolbar data
 * plus the options bag core `createPreprPreview` accepts.
 */
export interface PreprToolbarComponentProps extends PreprToolbarProps {
  options?: PreprPreviewOptions;
}

/**
 * Header names the Prepr API expects; the casing must match exactly.
 *
 * @deprecated Unused by the toolkit; use the keys of `PreprHeaders`.
 */
export type PreprHeaderName =
  | 'prepr-customer-id'
  | 'Prepr-Segments'
  | 'Prepr-ABtesting'
  | 'User-Agent'
  // Accepted for backward compatibility; the API reads `User-Agent`.
  | 'Prepr-User-Agent';

/** The two sides of an A/B test. */
export type PreprVariant = 'A' | 'B';

/** @deprecated Unused by the toolkit; kept so existing imports compile. */
export type PreprEnvironment = 'preview' | 'production';

/**
 * Events the preview announces: as a `prepr_preview_bar` `CustomEvent` on
 * `window`, and to the Prepr editor when the page runs inside it.
 */
// Wire protocol shared with the Prepr editor. The mixed snake_case/camelCase is
// frozen — renaming any member breaks the editor integration.
export type PreprEventType =
  | 'segment_changed'
  | 'variant_changed'
  | 'edit_mode_toggled'
  | 'preview_mode_toggled'
  | 'getScrollPosition'
  | 'loaded'
  | 'field_edit_requested'
  | 'live_ready'
  | 'navigation_blocked';

/**
 * The headers to send with a Prepr GraphQL request so the API personalizes
 * the response for this visitor. `getPreprHeaders` returns them; spread them
 * into the request's `headers`.
 */
export interface PreprHeaders {
  readonly 'prepr-customer-id'?: string;
  readonly 'Prepr-Segments'?: string;
  readonly 'Prepr-ABtesting'?: PreprVariant;
  readonly 'Prepr-Preview-Bar'?: 'true';
  readonly 'Prepr-Context-utm_source'?: string;
  readonly 'Prepr-Context-utm_medium'?: string;
  readonly 'Prepr-Context-utm_term'?: string;
  readonly 'Prepr-Context-utm_content'?: string;
  readonly 'Prepr-Context-utm_campaign'?: string;
  readonly 'Prepr-Context-initial_referral'?: string;
  readonly 'Prepr-Visitor-IP'?: string;
  readonly 'Prepr-Hubspot-Id'?: string;
  readonly 'Prepr-Customer-Id-Created'?: 'true';
  /** The visitor's browser User-Agent, used by the API for device detection. */
  readonly 'User-Agent'?: string;
  /** @deprecated Never populated; the visitor's value is under `User-Agent`. */
  readonly 'Prepr-User-Agent'?: string;
  readonly 'Prepr-Package'?: string;
}

/** Why a `PreprError` was thrown; read it from `error.code`. */
export type PreprErrorCode =
  | 'INVALID_TOKEN'
  | 'MISSING_TOKEN'
  | 'HTTP_ERROR'
  | 'FETCH_ERROR'
  | 'INVALID_RESPONSE'
  | 'CONTEXT_ERROR';
