# Changelog

All notable changes to `@preprio/toolkit`. The package follows
[semantic versioning](https://semver.org/). Entries are generated from
[changesets](../../.changeset/README.md) when a release is cut, grouped by bump
type; releases up to 1.0.1 were written by hand in
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style. Releases before
1.0.0 are listed on the
[GitHub releases page](https://github.com/preprio/prepr-toolkit/releases).

## 1.0.4

### Patch Changes

- Visual editing: a bare `data-prepr-edit-target` written in React (rendered as `data-prepr-edit-target="true"`) no longer becomes the field path. Clicks on such elements sent `field: "true"` to the editor and the hover label read "True"; `true` and `false` values are now treated as no field hint.
- Clicking text in an entry that was reordered in a stack (dynamic content or another list) before saving now focuses that entry in the Prepr editor. The page's edit links still pointed at the position the entry was saved in, so the editor scrolled to that slot and focused whatever entry sat there now.

## 1.0.3

### Patch Changes

- The visual editor's hover and selection outlines now show on fields inside a modal `<dialog>` (opened with `showModal()`), a popover or a fullscreen element. Those are drawn in the browser's top layer, above every z-index, and covered the outlines before. In browsers without the Popover API the outlines keep their previous stacking.

## 1.0.2

### Patch Changes

- Fix: `livePreviewFetch` no longer shows content from before the editor's last save. On a deployment with more than one server instance (Vercel, serverless), an instance that missed the refresh after a save could keep serving its earlier response to the next unsaved change, so a removed section came back. `PreprRefresh` now sends a content revision with the unsaved changes and starts a new one on every save; `livePreviewFetch` reuses a response only within one revision, and renders without unsaved changes no longer store anything. Each instance fetches once after a save. Update `@preprio/toolkit` and nothing else changes; apps that worked around this with their own save cookie in the key can drop it.

## 1.0.1

### Fixed

- **Live preview: images picked in an empty field.** An image picked in a
  section added before save, or in any empty single-image field, now shows
  before save. The editor sends such a field as a list; it is now returned
  as one object when the page shows that the field holds one asset.

## 1.0.0

**No breaking changes since 0.4.3**: every export, option, cookie, header and
`data-prepr-*` attribute keeps its name and behaviour, so upgrading from 0.4.x
or a 1.0.0 release candidate is a version bump.

```bash
npm install @preprio/toolkit@latest
```

### Added

- **Live preview.** The page shows what an editor types in Prepr before they
  save.
  - Next.js: `normalizeQuery` for server components, with `PreprRefresh`
    from the new `@preprio/toolkit/nextjs/live` in the root layout. Updates
    while typing need Next.js 16; older versions update on save. Plus
    `useLive` and `initLivePreview` for client components. `livePreviewFetch`
    reuses a query's last response while an editor types, so only a page
    load or a save fetches from Prepr.
  - Astro: `normalizeQuery` from `@preprio/toolkit/astro`.
  - SvelteKit: `normalizedQuery` from the new `@preprio/toolkit/sveltekit/live`.
  - Nuxt: `useNormalizedQuery` from the new `@preprio/toolkit/nuxt/live`.
  - Any other stack: `normalizeQuery`, `readLiveLogFromRequest` and
    `startHtmlLivePreview` from the core.
  - `syncDebounceMs` on `PreprRefresh` and `startHtmlLivePreview` sets how
    long typing pauses before changes go to the server. Default `0`: a change
    goes out as soon as the editor sends it, and renders run one at a time.
  - Rich text links to items and assets keep the href the page shows for
    them. A link added since the last save shows as its text until save.
- **`@preprio/toolkit/codegen`.** The `preprIds` document transform selects
  `_id` wherever the schema has one, which live preview and click-to-edit
  match on. `createPreprIds` and `addPreprIds` cover custom setups, and
  `createPreprIds({ optionalInTypes: true })` types the added `_id` as
  optional for hand-written test data.
- **Visual editor inside the Prepr editor.** Outlines and labels in the
  editor's language, images click-to-edit (including the right image of a
  gallery or slider), scroll to the field selected in the editor, list-item
  precision, linked items told apart from unrelated content, and a prompt
  before the preview navigates away from the open item.
- `previewAttrs` and `stegaTarget` make values without an edit link
  click-to-edit. `annotateEditLinks` adds list entry ids to edit links.
- New markup attributes: `data-prepr-entry-id`, `data-prepr-reference` and
  `data-prepr-other-item`; `data-prepr-edit-target` accepts a field hint.
- Options: `strictMode` for preview tokens in GraphQL strict mode, and
  `allowedEditorOrigins: ['*']` for development.
- `operationName` on `useNormalizedQuery` and `normalizedQuery`, for query
  documents that hold several operations.
- `navigation` prop on the Nuxt and SvelteKit `PreprToolbar`, to route segment
  and variant changes through the app's router.
- `extractAccessToken`, `validatePreprToken` and `PreprError` are exported
  from `@preprio/toolkit/astro`, as from the other framework entry points.
- Exported types that public signatures already referenced: `Locale`,
  `EditorHandshake`, `EditorReference`, `EditorAsset`, `ScrollToFieldMessage`,
  `LiveEditTarget`, `LiveValue`, `LiveListEntry`, `LiveObject`, `LiveScalar`.

### Changed

- `getToolbarProps` logs a server-side `console.warn` when it cannot load
  the segments, once per distinct failure. It still returns an empty list and
  never throws. The warning names the error code and never includes the token.
- `getPreprEnvironmentSegments` names "Enable edit mode" in its
  `INVALID_RESPONSE` error when the access token cannot list segments. Prepr
  only exposes segments to tokens with that option checked.

### Fixed

- The middleware no longer fails the request when a query param, cookie or
  header holds a character above U+00FF, such as `€` in a UTM tag. Such
  characters are forwarded percent-encoded.
- Astro and SvelteKit: the middleware sets its cookie on responses with
  immutable headers, such as `Response.redirect`, instead of failing the
  request.
- Astro, SvelteKit and Nuxt: `Prepr-*` headers a visitor sends are removed
  from the request, as on Next.js, so they never reach the Prepr API.
- Nuxt: a `Host` header that is not a valid host no longer fails the request.
- The segment picker no longer lists the folders segments are grouped in.
  `getPreprEnvironmentSegments` leaves out `_Segments` entries without an
  `api_id`.
- In preview, the visitor id cookie gets `SameSite=None; Secure` like the
  other preview cookies, so the Prepr editor's iframe keeps one visitor id
  instead of creating a new one per page view. Production cookies are
  unchanged.
- `x-forwarded-proto` is read case-insensitively.
- Next.js: a segment, variant or preview switch in the toolbar also refreshes
  shared layouts, not only the page.
- Stega auto-cleaning also cleans a document title set later by client-side
  navigation, and checks hidden text at most once per frame while styles keep
  changing.
- The toolbar's `strictMode` option and `debug` flag apply to live preview in
  every framework, and Nuxt and SvelteKit share the editor origin with the
  toolbar.
- CommonJS consumers resolve the `.d.cts` type declarations.
- The middleware issues a visitor id on Node 18, where `crypto.randomUUID` is
  not a global.
- `readLiveLogFromRequest` accepts live re-renders behind a proxy that
  terminates TLS, by honouring `x-forwarded-proto`.
- `stegaTarget` and the browser cookie reader no longer throw on a malformed
  percent-encoding.
- The "All other users" segment is translated.
- A rescan scheduled by the stega scanner no longer runs after edit mode
  stops, and a toolbar element that is detached and attached again follows its
  store.
- The toolbar no longer makes iOS Safari zoom in when the segment dropdown
  opens.

### Security

- Editor messages are accepted only from the window that frames the page, not
  from any window on an allowed origin.

### Deprecated

- The `PreprEnvironment` and `PreprHeaderName` types. The toolkit never used
  them; they stay exported until the next major version.

### Documentation

- The README is an overview with a step-by-step live preview setup. The
  per-framework guides, configuration, API reference, visual editing and
  troubleshooting are in
  [`packages/toolkit/docs`](https://github.com/preprio/prepr-toolkit/tree/main/packages/toolkit/docs).
- Troubleshooting covers an empty segment picker, live preview on Next.js and
  Astro, values cleaned with `stegaClean`, and importing the toolbar in a
  Next.js client component.
