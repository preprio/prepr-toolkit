'use server';

import * as nextCache from 'next/cache';
import { cookies, headers } from 'next/headers';

import { parsePatchLog } from '../core/live-preview/normalize-query';
import { isPreviewFromHeaders } from '../core/server';
import { LIVE_LOG_COOKIE, parseRevision, putLiveLog } from './live-log';

/**
 * Server action that re-renders the current route with the editor's unsaved
 * changes, for `normalizeQuery` to apply. Called by `PreprRefresh`.
 *
 * Anyone can call a server action on a production deployment, so it does
 * nothing unless the Prepr middleware ran with `preview: true`, and the log
 * is validated as hostile input. Requires Next.js 16 (`refresh`); on older
 * versions it is a no-op and the page updates on save only.
 *
 * `options.revision` names the saved content the log applies to; the client
 * changes it on every save. `livePreviewFetch` reuses a response only within
 * one revision, so a response fetched before a save is never shown after it,
 * whichever server instance holds it. Without a valid revision every render
 * fetches.
 *
 * Resolves to `false` only when this Next.js version cannot re-render with
 * unsaved changes, so the caller can stop sending them; `true` otherwise,
 * whatever the log holds.
 */
export async function syncPreprLiveLog(
  log: unknown,
  options?: unknown,
): Promise<boolean> {
  const refresh = (nextCache as { refresh?: () => void }).refresh;
  if (typeof refresh !== 'function') return false;
  if (!isPreviewFromHeaders(await headers())) return true;
  const parsed = parsePatchLog(log);
  if (!parsed.length) return true;
  const revision = parseRevision(
    typeof options === 'object' && options !== null
      ? (options as { revision?: unknown }).revision
      : undefined,
  );
  (await cookies()).set(LIVE_LOG_COOKIE, putLiveLog(parsed, revision), {
    // Expired on arrival: only the re-render of this request reads it.
    maxAge: 0,
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
  });
  refresh();
  return true;
}
