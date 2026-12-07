# Releasing `@preprio/toolkit`

> **For Prepr maintainers.** Publishing requires write access to this repository.
> If you are contributing a change, see [CONTRIBUTING.md](./CONTRIBUTING.md) — your
> work reaches npm through a maintainer cutting a release.

Read this before your first release. You don't publish from your laptop — you push a
`v*` tag and the `Release` workflow does the rest. Your job is to turn the pending
changesets into a version bump and push the tag; everything after that is automated.

Current version is in `packages/toolkit/package.json`.

## How the publish authenticates

There is **no npm token anywhere** — not in repository secrets, not on a laptop. npm
Trusted Publishing (OIDC) establishes the trust instead: npm accepts publishes of
`@preprio/toolkit` that come from `preprio/prepr-toolkit` via `release.yml`, and from
nothing else.

At publish time the workflow's `id-token: write` permission mints a short-lived
credential that npm verifies against that configuration. Nothing long-lived exists to
leak or rotate, and a fork cannot publish — the identity npm checks is the repository
_and_ the workflow file.

Trusted Publishing is configured on npmjs.com under the package's Settings → Trusted
Publisher. It is already set up; you should not need to touch it.

The publish step uses `npm publish`, not `pnpm publish`. Trusted Publishing is
implemented in the npm CLI and requires npm >= 11.5.1; `pnpm@9.15.0`, which this repo
pins, has no OIDC support in its own publish path. The runner's Node 22 ships npm
10.x, still below the threshold, so the workflow installs npm 11 for that step
alone.

If this repo moves to a newer pnpm, check whether that version publishes via OIDC on
its own — if it does, the `npm install -g npm@11` step can go and the publish can
go back to `pnpm publish --filter @preprio/toolkit`.

After a release, confirm what landed — the registry is the only source of truth for
what consumers get:

```bash
npm view @preprio/toolkit versions --json
npm view @preprio/toolkit dist-tags --json
```

## Version policy

The package follows plain semver. Every stable release publishes to `latest`, so
`npm install @preprio/toolkit` just works. The public API is held stable across
minor and patch releases, and a breaking change only ships as a major bump.

The public API is everything a consumer can depend on: exports and their types,
option names and defaults, cookie and header names, `data-prepr-*` attributes, CSS
custom properties, and the message format shared with the Prepr editor.

| Change                                                                       | Bump      | Example           |
| ---------------------------------------------------------------------------- | --------- | ----------------- |
| Breaking change — an export removed, renamed, or narrowed; a default changed | **major** | `1.2.3` → `2.0.0` |
| New feature, backward compatible                                             | **minor** | `1.2.3` → `1.3.0` |
| Bugfix                                                                       | **patch** | `1.2.3` → `1.2.4` |

Every breaking change gets an entry in [Breaking changes](#breaking-changes), newest
first, with the diff a consumer needs to apply. That section is the migration guide.
Prefer a deprecation cycle over an outright removal: mark the old API `@deprecated`
in a minor, keep it working, and remove it in the next major.

Every change a consumer will notice gets a [changeset](./.changeset/README.md): a
small file in `.changeset/` with the bump type and the changelog text, committed in
the same PR as the change (`pnpm changeset`). The bump type follows the table above.
At release time those files become the version bump and the
[`packages/toolkit/CHANGELOG.md`](./packages/toolkit/CHANGELOG.md) entry; nobody
edits the changelog by hand.

## Cutting a release

### 1. Version the package on `develop`

`main` does not accept direct pushes, so the bump travels with the changes: run this
on an up-to-date `develop` (or a branch off it that merges into `develop`).

```bash
pnpm changeset status   # what is pending and which bump it adds up to
pnpm version-packages
```

`version-packages` runs `changeset version`, which deletes every pending
`.changeset/*.md`, bumps `packages/toolkit/package.json` by the highest bump among
them (one `minor` and three `patch` changesets make a minor), and prepends the
release to `packages/toolkit/CHANGELOG.md`. It then runs `scripts/sync-version.mjs`,
which writes the same version into `packages/toolkit/src/version.ts`.

### 2. Review and commit

Read the new changelog entry — it is the changesets' text verbatim, grouped under
`Major Changes` / `Minor Changes` / `Patch Changes`. Tidy the wording there if needed,
then commit everything it touched as `release: vX.Y.Z`.

The version lives in two places, `package.json` and `src/version.ts`, and they must
match. `version-packages` writes both; if they ever diverge,
`packages/toolkit/scripts/check-version.mjs` fails the build during `prebuild`. That's
the safety net — but it fires in CI _after_ you've pushed the tag, and cleaning up a
pushed bad tag is annoying, so don't bump either one by hand.

### 3. Get the changes onto `main`

Merge `develop` into `main` through a PR:

```bash
gh pr create --base main --head develop --title "release: vX.Y.Z"
```

Merge that, then start clean from `main`:

```bash
git checkout main && git pull
```

Make sure `git status` is clean and `packages/toolkit/package.json` reads the version
you are about to tag, then run `pnpm check:all` locally and confirm it passes.
Nothing has verified `main` for you — the release workflow is the only thing that
runs the checks, so anything broken surfaces after you have pushed the tag, which is
the most annoying time to find out.

### 4. Tag and push the tag

The tag is the version with a `v` in front. Nothing else.

**Run the preflight check first.** A tag pushed against the wrong commit cannot be
deleted, so the version number is lost — this has cost two numbers already:

```bash
pnpm preflight:tag
```

It verifies you are on `main`, in sync with `origin/main`, with a clean tree, both
version locations matching, and the tag not already taken. It prints the exact tag
commands when everything passes.

```bash
git tag v0.1.1
git push origin v0.1.1
```

Push the tag by name. A plain `git push` leaves the tag sitting on your machine and
nothing happens — if you pushed and no workflow
started, this is why.

### 5. Watch the workflow

Open the Actions tab and follow the `Release` run. In order, it:

1. verifies your tag matches `packages/toolkit/package.json` and fails immediately if not,
2. runs `pnpm typecheck`, `pnpm test`, `pnpm build`,
3. publishes to npm with [provenance](https://docs.npmjs.com/generating-provenance-statements),
4. creates a GitHub release with notes generated from the commits since the last tag.

Green is not proof. Confirm the version is actually live — and that it landed on the
dist-tag you expected:

```bash
npm view @preprio/toolkit versions --json
npm view @preprio/toolkit dist-tags --json
```

If your version is missing, the run should have failed — read the `Publish` step's
log. `ENEEDAUTH` means OIDC did not authenticate (check that Trusted Publishing on
npmjs.com still points at `release.yml`, and that the workflow kept its
`id-token: write` permission).

The `CI` workflow runs the same checks on every pull request and on `main`, so a
green `main` should release cleanly. `pnpm check:all` before tagging confirms it
locally.

## Prerelease versions

Ship a prerelease when you want a specific version installable for testing without
affecting anyone on `latest` — typically a release candidate of a feature branch that
a developer needs to try before it merges.

Any version with a hyphen is a prerelease. It publishes under its identifier as the
npm dist-tag (`0.5.0-rc.1` → `rc`, `0.5.0-beta.2` → `beta`) and is marked as a
prerelease on GitHub. `latest` is untouched, and semver ranges skip prereleases, so
neither `pnpm add @preprio/toolkit` nor an existing `^0.4.0` dependency ever
resolves to it. Only someone asking for the tag or the exact version gets it.

Prereleases may be tagged from any branch — no merge to `main` needed. On the feature
branch:

```bash
(cd packages/toolkit && npm version 0.5.0-rc.1 --no-git-tag-version)
node scripts/sync-version.mjs   # writes 0.5.0-rc.1 into src/version.ts
# commit both as "release: v0.5.0-rc.1"
git push -u origin feature/live-preview
pnpm preflight:tag        # accepts any branch for a prerelease version
git tag -a v0.5.0-rc.1 -m "release: v0.5.0-rc.1" && git push origin v0.5.0-rc.1
```

Note `--no-git-tag-version` — without it npm creates its own tag and you end up with
two. Pick the version the feature will eventually ship as (a minor for a new feature)
and count the `rc.N` up for each round of fixes.

Prereleases bypass Changesets on purpose: don't run `version-packages` for an rc. The
feature's changeset stays pending and lands in the changelog with the stable release.

Installing it:

```bash
pnpm add @preprio/toolkit@rc          # newest rc
pnpm add @preprio/toolkit@0.5.0-rc.1  # pin one exactly
```

Going stable afterwards is a normal release: merge the feature, run
`pnpm version-packages` on `develop`, tag `v0.5.0` from `main`. If `package.json`
still holds the rc version at that point, Changesets bumps from it (a `minor` on
`0.5.0-rc.1` gives `0.5.0`). The `rc` dist-tag keeps pointing at the last
candidate; that is harmless, but it can be removed with
`npm dist-tag rm @preprio/toolkit rc`.

## Breaking changes

A breaking change ships as a **major** bump (see [Version policy](#version-policy)).
Every one gets an entry here, newest first, with the diff a consumer applies to
upgrade. Entries from before `v0.4.0` predate this policy and shipped as minors.

### 1.0.0 — no breaking changes

`1.0.0` is `0.4.3` plus live preview, the visual editor and fixes. Nothing was
removed, renamed or narrowed, and no default changed; upgrading from any `0.4.x`,
`0.5.0-rc.x` or `1.0.0-rc.x` is a version bump. The `PreprEnvironment` and `PreprHeaderName` types are
deprecated and stay exported until `2.0.0`. See [`CHANGELOG.md`](./packages/toolkit/CHANGELOG.md).

### 0.3.3 — no breaking changes

Bugfix and a backward-compatible option; nothing to migrate. Listed here only
because the auto-clean behaviour it changes is worth knowing about.

Stega auto-cleaning dropped whole batches of mutations when they arrived faster
than its 50ms debounce — each restart cancelled the pending flush while the
nodes it covered were held in a local set that went out of scope. On a page that
streams or hydrates in bursts, most encoded text stayed unstripped and untagged.
Nodes are now accumulated across debounce restarts.

New `autoClean` option on `createPreprPreview` (default `true`, matching prior
behaviour) turns the text stripping off for sites that strip the payload
themselves. Click-to-edit tagging is unaffected either way.

### 0.3.2 — click-to-edit skips elements that render no box

> `v0.3.0` and `v0.3.1` were both tagged against a commit whose tree still held the
> previous version — `main` had not yet merged the bump either time — so the release
> run failed its version check before publishing. The ruleset blocks tag deletion, so
> both remain in the history pointing at commits that never shipped. `0.3.2` is the
> first release of this change.

No API changed. Edit mode now refuses to tag an element that cannot be hovered or
outlined, so a site that hides the stega payload in a `display: none` /
`visibility: hidden` / `hidden` element loses a tag it was previously given.

Nothing observable breaks: those elements were tagged and permanently inert. The
overlay measures `getBoundingClientRect()` and hover resolves through `closest()`
from the moused-over element, so an element with no layout box could never receive
either. The tag existed and did nothing.

`data-prepr-edit-target` is how a hidden payload becomes editable — put it on the
visible ancestor that should take the outline and the click:

```diff
-<p>Product title<span hidden>{encodedPayload}</span></p>
+<p data-prepr-edit-target>Product title<span hidden>{encodedPayload}</span></p>
```

The attribute is not new — `createStegaAutoClean` already honoured it while the
click-to-edit tagging pass did not, so the two passes disagreed about which element
was editable for the same markup. Both now resolve the target the same way.

Sites that render encoded text normally (the overwhelmingly common case, where the
payload rides on the visible text node) are unaffected.

## When something goes wrong

### The tag didn't trigger anything

You never pushed the tag (`git push origin vX.Y.Z`), or pushed it to the wrong remote. Check with
`git ls-remote --tags origin`.

### "Tag X != package.json Y"

Your tag and `package.json` disagree. The usual cause is tagging `main` before the
release PR that carries the version bump was merged, so the tag points at a tree
still holding the previous version.

**The tag cannot be reused.** Deleting it locally works, but the ruleset rejects the
remote delete:

```
! [remote rejected] v0.3.0 (push declined due to repository rule violations)
```

So the burned version number is gone for good. Recover by releasing the next patch:

```bash
git checkout main && git pull          # confirm the bump is actually on main
```

Bump both version locations to the next patch, commit, and tag that. Add a note to
the new version's [Breaking changes](#breaking-changes) entry recording which tag was
stranded and why — `v0.2.0-beta.1` and `v0.3.0` both have one.

To avoid it entirely: merge the release PR first, then `git checkout main && git
pull`, confirm `package.json` reads the version you are about to tag, and only then
create the tag.

### A tag exists that was never published

`v0.2.0-beta.1` is tagged but never reached npm — its release run failed at
`pnpm typecheck` before the publish step. A repository ruleset blocks tag deletion, so
it stays in the history pointing at a commit that never shipped. Skip the version and
tag the next one; do not try to reuse it.

### The workflow failed after publishing

Check npm first with `npm view @preprio/toolkit version`. If the version is already
up there, the publish succeeded and only the GitHub release step failed — don't
re-run the workflow, since npm will reject the duplicate publish. Create the GitHub
release by hand instead.

### You published something broken

npm does not let you republish a version. Deprecate it and fix forward:

```bash
npm deprecate @preprio/toolkit@0.1.1 "Broken release, use 0.1.2"
```

Then cut a new patch release with the fix. Don't reach for `npm unpublish` — it only
works within 72 hours and it breaks every install that already resolved to that
version. Deprecate instead.

## Things to know

- **Versioning and the changelog come from [Changesets](https://github.com/changesets/changesets).**
  Config is in `.changeset/config.json`; `.changeset/changelog.mjs` formats the
  entries (the default generator minus commit hashes). Only `@preprio/toolkit` is
  versioned — the private `examples/*` workspaces are skipped. Changesets only
  versions here; publishing stays with the tag-triggered `Release` workflow, and
  `changeset publish` is not used.
- **GitHub release notes come from commit subjects.** Write conventional-commit style
  subjects (`fix:`, `feat:`, `chore:`) and the generated notes come out readable for
  free. The changelog is the curated, consumer-facing record; the GitHub release is
  the commit log.
