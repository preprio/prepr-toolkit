# Changesets

Release notes for `@preprio/toolkit` are written here, one file per change, and
folded into [`packages/toolkit/CHANGELOG.md`](../packages/toolkit/CHANGELOG.md)
when a release is cut. Don't edit the changelog by hand.

## Adding a changeset

Any PR a consumer of `@preprio/toolkit` will notice gets one:

```bash
pnpm changeset
```

Pick `@preprio/toolkit`, choose the bump (see the version policy in
[`RELEASING.md`](../RELEASING.md#version-policy): `major` for a breaking change,
`minor` for a backward-compatible feature, `patch` for a fix), and write the
summary. This creates a file like `.changeset/brave-lions-dance.md`; commit it
with the change.

```md
---
'@preprio/toolkit': minor
---

**Consent.** New `consent` option on the middleware, plus `revokeTracking()`.
```

The summary is the changelog entry, verbatim. Write it for someone upgrading the
package: what changed for them, with the export or option name in backticks. It
may span several lines and contain nested bullets or code blocks.

Internal changes (tests, CI, examples, docs-only, refactors with no observable
effect) need no changeset. The `examples/*` workspaces are private and never
versioned.

## Cutting a release

`pnpm version-packages` consumes every pending changeset: it bumps
`packages/toolkit/package.json`, writes the matching `src/version.ts`, and adds
the release to the changelog. The full process is in
[`RELEASING.md`](../RELEASING.md).
