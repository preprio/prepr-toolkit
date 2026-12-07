#!/usr/bin/env node
/**
 * Writes the version from packages/toolkit/package.json into
 * packages/toolkit/src/version.ts. Runs after `changeset version` (see the
 * `version-packages` script), which only knows about package.json.
 *
 * `packages/toolkit/scripts/check-version.mjs` fails the build if the two ever
 * disagree; this script is what keeps them from disagreeing.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const pkgUrl = new URL('../packages/toolkit/package.json', import.meta.url);
const versionUrl = new URL(
  '../packages/toolkit/src/version.ts',
  import.meta.url,
);

const { version } = JSON.parse(readFileSync(pkgUrl, 'utf8'));
const source = readFileSync(versionUrl, 'utf8');
const pattern = /VERSION = '[^']*'/;

if (!pattern.test(source)) {
  console.error("Could not find `VERSION = '...'` in src/version.ts.");
  process.exit(1);
}

const next = source.replace(pattern, `VERSION = '${version}'`);
if (next !== source) writeFileSync(versionUrl, next);
console.log(`src/version.ts -> ${version}`);
