---
'@preprio/toolkit': minor
---

`livePreviewFetch` takes an optional `scope` in its key, for whatever else the fetcher sends that changes the response: the GraphQL endpoint or environment, `Prepr-Locale`, segments the app sets itself. Without it, two locales or environments with the same query and variables could share a stored response.

```ts
await livePreviewFetch(
  { query: GetPageDocument, variables: { slug }, scope: { locale } },
  () => fetchFromPrepr(GetPageDocument, { slug, locale }),
  { enabled: preview },
);
```
