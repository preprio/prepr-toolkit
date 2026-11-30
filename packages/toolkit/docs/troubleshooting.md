# Troubleshooting

[← Back to the README](../README.md)

## Toolbar not showing

- **Check the preview flag**: `{ preview: true }` must reach the middleware, and `getToolbarProps` must actually be called. Log the boolean you are passing — an environment check that resolves to `false` is the most common cause.
- **Verify the GraphQL URL**: it must match `https://graphql.prepr.io/YOUR_ACCESS_TOKEN`.
- **Check the token permissions**: "Enable edit mode" must be checked on the token in Prepr.
- **Confirm the middleware matcher**: if `config.matcher` excludes the current path, no Prepr headers were set for it. `getPreprUUID()` returning `null` confirms this.
- **Check for `prepr_hide_bar=true`** in the URL, which suppresses the bar by design.

## Click-to-edit not working on some elements

- **Check the token permissions**: "Enable edit mode" must be checked on the token in Prepr.
- **Check whether the encoded text sits in an element that stays hidden.** The parent of the encoded text node is what becomes editable. A parent that renders no box (`display: none`, `visibility: hidden`, the `hidden` attribute) is tagged once it is shown, but text that is never shown cannot be hovered or clicked. Put `data-prepr-edit-target` on the visible ancestor that should be editable instead. See [Choosing the element that becomes editable](./visual-editing.md#choosing-the-element-that-becomes-editable).
- **Check whether the value is cleaned before it renders.** `stegaClean` removes the edit link along with the invisible characters, so the element showing a cleaned value is not tagged. Add `previewAttrs(stegaTarget(value), { enabled })` to that element, see [Stega auto-cleaning](./visual-editing.md#stega-auto-cleaning). With live preview, clean after `normalizeQuery`, see [Text contains invisible characters](#text-contains-invisible-characters).
- **Inspect the tagged elements**: `document.querySelectorAll('[data-prepr-encoded]')` in the console lists everything edit mode found. An element you expected to be in that list points at one of the cases above.

## Headers not working

- **Middleware setup**: confirm the middleware runs for the route. In Next.js, `proxy.ts` (`middleware.ts` on Next.js 15 and older) sits in the project root or `src/` and its matcher covers the path. `getPreprUUID()` returning `null` means it did not run.
- **API calls**: personalization only works if you spread `getPreprHeaders()` into your GraphQL fetch. Missing headers is the most common reason segments appear to have no effect.
- **Chained middleware (Next.js)**: when chaining, pass the existing `NextResponse` as the second argument. Creating a fresh `NextResponse.next()` afterwards discards Prepr's request headers.

## Live preview does not update

- **Next.js: check `PreprRefresh`**: `normalizeQuery` applies the changes, but `PreprRefresh` in the root layout is what sends them to the server while an editor types. Without it the page only updates on save.
- **Astro: check that the page renders on demand**: a prerendered page cannot be rendered again with the changes. Use `output: 'server'`, or `export const prerender = false` on the page.
- **Check `enabled`**: every live preview entry point needs your preview flag. On Next.js and Astro the middleware must also run with `preview: true` for that page.
- **Check the preview URL in Prepr**: it must point at a deployment that uses the GraphQL Preview token. A production build with preview off shows saved content only.
- **Check `_id`**: an item or component whose query does not select `_id` stays static. Add the `preprIds` Codegen transform, or see [Preparing your queries](./live-preview.md#preparing-your-queries).
- **Check the frame**: a `Refused to frame` error in the browser console means your `Content-Security-Policy` `frame-ancestors` does not list your Prepr environment, or the response carries `X-Frame-Options`.
- **Check the editor origin**: with `debug: true`, a console line `ignored editor handshake from origin …` names an origin that is not allowed. Add it to `allowedEditorOrigins` when Prepr runs on your own domain.
- **Next.js only shows changes on save**: `normalizeQuery` with `PreprRefresh` needs Next.js 16 or later.

## Segment or variant resets inside the Prepr editor

The preview is a cross-site iframe there, and browsers only keep cookies marked `SameSite=None; Secure`, which requires HTTPS. Serve the preview deployment over HTTPS; behind a proxy, forward `x-forwarded-proto`. With a hand-written adapter, pass each cookie's `sameSite` and `secure` through, see [Any other framework](./other-frameworks.md).

## Text contains invisible characters

Preview content carries its edit link as invisible characters inside the text. The toolkit strips them from the page, but a value you read in code still has them: comparisons, `length` and sorting are off. Pass it through `stegaClean(value)` first.

- **Use `stegaClean`, not a general pattern.** A pattern like `\p{Cf}` also removes soft hyphens, the joiners inside emoji and in scripts like Persian, and text direction marks. `stegaClean` removes the edit link only.
- **Clean after `normalizeQuery`, not before.** Live preview finds content by `_id` and works without the characters, but click-to-edit reads them. A result cleaned before it reaches `normalizeQuery` loses click-to-edit, also on entries an editor adds before saving.

## Segment picker is empty

The toolbar lists the segments `getToolbarProps` fetched from Prepr. Only "All other users" (or nothing) in the dropdown means that fetch failed, and the server log has a line starting with `[Prepr] Could not load segments for the toolbar`.

- **Check the token permissions**: Prepr only lists segments to access tokens with "Enable edit mode" checked. Without it the log line says the token cannot list segments. Check the option on the token behind your GraphQL URL in **Settings → Access tokens**.
- **Check the GraphQL URL**: `MISSING_TOKEN` or `INVALID_TOKEN` in the log line means the URL your deployment passes is empty or malformed, often an unset environment variable.
- **Check that the page renders per request**: a page prerendered at build time keeps the segment list from that build. Render the preview on demand.

## Segments switch but content does not change

The toolbar sets the segment; your data fetch decides what to do with it. Check that the fetch forwards `getPreprHeaders()` and is not being served from cache — use `cache: 'no-store'`, or Apollo's `fetchPolicy: 'no-cache'`, on personalized queries.

## Build issues

- **Server helpers in client components**: the Next.js helpers read `next/headers` and are server-only. Calling them from a `'use client'` component fails at build time.
- **Toolbar in a client component**: in a `'use client'` file, import `PreprToolbar` and `PreprTrackingPixel` from `@preprio/toolkit/nextjs/components`. Importing them from `@preprio/toolkit/nextjs` also pulls in the server helpers, and the build fails on `next/headers`.
- **Missing peer dependencies**: importing `/nextjs` without `next`, `react`, and `react-dom` installed will not resolve. The core and `/astro` entry points have no framework peers.

## Error handling

Fetch and token failures throw `PreprError`, which carries a machine-readable code:

```typescript
import { PreprError, getPreprEnvironmentSegments } from '@preprio/toolkit';

try {
  const segments = await getPreprEnvironmentSegments(
    process.env.PREPR_GRAPHQL_URL!,
  );
} catch (error) {
  if (error instanceof PreprError) {
    console.log('Error code:', error.code);
    console.log('Context:', error.context);
  }
}
```

Codes: `INVALID_TOKEN`, `MISSING_TOKEN`, `HTTP_ERROR`, `FETCH_ERROR`, `INVALID_RESPONSE`, `CONTEXT_ERROR`.

`getToolbarProps` is the exception — it swallows these and returns an empty segment list, so a bad token cannot crash your app. It logs one `console.warn` on the server per distinct failure, with the error code and message (never the token).

## Debug mode

Logs what the toolbar, the editor bridge and live preview do to the browser console:

```tsx
<PreprToolbar {...toolbarProps} options={{ debug: true }} />
```
