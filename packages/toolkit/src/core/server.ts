import { VERSION } from '../version';
import { resolveFeatures } from './features';
import type {
  PreprErrorCode,
  PreprFeatures,
  PreprHeaders,
  PreprSegment,
  PreprToolbarProps,
} from './types';

/** Error thrown by the token helpers and the segments fetch. */
export class PreprError extends Error {
  constructor(
    message: string,
    public readonly code: PreprErrorCode,
    public readonly context?: string,
    public readonly originalError?: Error,
  ) {
    super(message);
    this.name = 'PreprError';
  }
}

/** Prepr Customer ID, or null if the middleware did not run for this request. */
export function getPreprUUIDFromHeaders(headers: Headers): string | null {
  return headers.get('prepr-customer-id');
}

/** Active segment ID, or null when no segment is selected. */
export function getActiveSegmentFromHeaders(headers: Headers): string | null {
  return headers.get('Prepr-Segments');
}

/** Active A/B variant (`'A'`/`'B'`), or null when no test is running. */
export function getActiveVariantFromHeaders(headers: Headers): string | null {
  return headers.get('Prepr-ABtesting');
}

const PREVIEW_PACKAGE_PART = /(?:^|;)\s*preview=true\s*(?:;|$)/;

/**
 * Whether the Prepr middleware handled this request with `preview: true`.
 * The middleware drops every `Prepr-*` header a client sends before it sets
 * `Prepr-Package`, so a visitor cannot forge it on a route the middleware
 * runs for. False when the middleware did not run.
 */
export function isPreviewFromHeaders(headers: Headers): boolean {
  return PREVIEW_PACKAGE_PART.test(headers.get('Prepr-Package') ?? '');
}

// Mirrors `PreprHeaders` in types.ts, casing included — consumers index the
// result by the declared casing (e.g. `result['Prepr-Segments']`).
const PREPR_HEADER_KEYS: readonly (keyof PreprHeaders)[] = [
  'prepr-customer-id',
  'Prepr-Segments',
  'Prepr-ABtesting',
  'Prepr-Preview-Bar',
  'Prepr-Context-utm_source',
  'Prepr-Context-utm_medium',
  'Prepr-Context-utm_term',
  'Prepr-Context-utm_content',
  'Prepr-Context-utm_campaign',
  'Prepr-Context-initial_referral',
  'Prepr-Visitor-IP',
  'Prepr-Hubspot-Id',
  'Prepr-Customer-Id-Created',
  'User-Agent',
  'Prepr-Package',
];

/**
 * Collect the Prepr headers into a `PreprHeaders`. Lookups are case-insensitive
 * per the Fetch spec, but the returned keys use the declared casing.
 */
export function getPreprHeadersFromHeaders(headers: Headers): PreprHeaders {
  const preprHeaders: {
    -readonly [K in keyof PreprHeaders]?: PreprHeaders[K];
  } = {};

  const copy = <K extends keyof PreprHeaders>(key: K): void => {
    const value = headers.get(key);
    if (value !== null) {
      // Header values arrive as plain strings; the interface narrows some of
      // them (Prepr-ABtesting to 'A' | 'B'), hence the cast.
      preprHeaders[key] = value as PreprHeaders[K];
    }
  };

  for (const key of PREPR_HEADER_KEYS) {
    copy(key);
  }

  return preprHeaders;
}

/**
 * Asserts `token` is the full `https://graphql.prepr.io/<token>` URL.
 * @throws PreprError if the token is missing or not an HTTPS URL.
 */
export function validatePreprToken(token: string): void {
  if (!token) {
    throw new PreprError(
      'Token is required',
      'MISSING_TOKEN',
      'validatePreprToken',
    );
  }
  if (!token.startsWith('https://')) {
    throw new PreprError(
      'Token must be a valid HTTPS URL',
      'INVALID_TOKEN',
      'validatePreprToken',
    );
  }
}

/**
 * Pulls the access token out of a GraphQL URL: `https://graphql.prepr.io/abc123`
 * -> `abc123`.
 * @throws PreprError if the URL is not a valid `graphql.prepr.io` URL.
 */
export function extractAccessToken(graphqlUrl: string): string {
  let url: URL;
  try {
    url = new URL(graphqlUrl);
  } catch (error) {
    throw new PreprError(
      'Token must be a valid URL',
      'INVALID_TOKEN',
      'extractAccessToken',
      error instanceof Error ? error : new Error(String(error)),
    );
  }

  if (url.hostname !== 'graphql.prepr.io') {
    throw new PreprError(
      'Token must be a graphql.prepr.io URL',
      'INVALID_TOKEN',
      'extractAccessToken',
    );
  }

  const pathParts = url.pathname.split('/');
  const token = pathParts[pathParts.length - 1];

  if (!token) {
    throw new PreprError(
      'Token URL is missing an access token segment',
      'INVALID_TOKEN',
      'extractAccessToken',
    );
  }

  return token;
}

// Prepr only adds `_Segments` to the schema of access tokens that have
// "Enable edit mode" checked; any other token answers with this validation error.
const SEGMENTS_FIELD_MISSING = /Cannot query field "_Segments"/;

function invalidSegmentsResponseMessage(json: unknown): string {
  const errors = (json as { errors?: unknown } | null)?.errors;
  const fieldMissing =
    Array.isArray(errors) &&
    errors.some((error: unknown) => {
      const message = (error as { message?: unknown } | null)?.message;
      return (
        typeof message === 'string' && SEGMENTS_FIELD_MISSING.test(message)
      );
    });

  return fieldMissing
    ? 'The access token cannot list segments. Check "Enable edit mode" on the token in Prepr (Settings → Access tokens).'
    : 'Invalid response format from Prepr API';
}

/**
 * Fetches the environment's segments from the Prepr API.
 *
 * `token` must be a Prepr GraphQL URL whose access token has "Enable edit
 * mode" checked: Prepr only exposes the segment list to those tokens.
 * @throws PreprError if the token is invalid or the request fails.
 */
export async function getPreprEnvironmentSegments(
  token: string,
): Promise<PreprSegment[]> {
  validatePreprToken(token);

  try {
    const response = await fetch(token, {
      headers: {
        'Prepr-Package': `@preprio/toolkit@${VERSION}`,
        // Duplicates the version in Prepr-Package. It keeps the User-Agent
        // format used by `@preprio/prepr-nextjs`, for Prepr API consumers that
        // still identify the toolbar by that string.
        'User-Agent': `Prepr-Preview-Bar/${VERSION}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      body: JSON.stringify({
        query: `{
                _Segments {
                    _id
                    name
                    api_id
                }
            }`,
      }),
    });

    if (!response.ok) {
      throw new PreprError(
        `HTTP ${response.status}: ${response.statusText}`,
        'HTTP_ERROR',
        'getPreprEnvironmentSegments',
      );
    }

    const json = await response.json();

    if (!json || !json.data || !Array.isArray(json.data._Segments)) {
      throw new PreprError(
        invalidSegmentsResponseMessage(json),
        'INVALID_RESPONSE',
        'getPreprEnvironmentSegments',
      );
    }

    // `_Segments` also lists the folders segments are grouped in. A folder has
    // no `api_id` and cannot be selected, so it is left out of the list.
    const entries = json.data._Segments as Array<
      PreprSegment & { api_id?: string | null }
    >;
    return entries
      .filter((entry) => entry.api_id !== null)
      .map(({ _id, name }) => ({ _id, name }));
  } catch (error) {
    if (error instanceof PreprError) {
      throw error;
    }
    throw new PreprError(
      'Failed to fetch segments from Prepr API',
      'FETCH_ERROR',
      'getPreprEnvironmentSegments',
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

const warnedSegmentsFailures = new Set<string>();

// One line per distinct failure keeps a misconfigured token visible in server
// logs without repeating it on every preview request. The token URL is never
// logged: it grants read access to the environment.
function warnSegmentsFailureOnce(error: unknown): void {
  const detail =
    error instanceof PreprError
      ? `${error.code}: ${error.message}`
      : 'unknown error';
  if (warnedSegmentsFailures.has(detail)) return;
  warnedSegmentsFailures.add(detail);
  console.warn(
    `[Prepr] Could not load segments for the toolbar (${detail}). The segment picker stays empty.`,
  );
}

/** Test-only; not re-exported from the package entry points. */
export function __resetSegmentsWarningsForTests(): void {
  warnedSegmentsFailures.clear();
}

/**
 * Never throws: a failed segments fetch yields an empty list so the toolbar
 * still renders, and logs one server-side warning per distinct failure. The
 * list is returned under both `segments` and the deprecated `data` alias.
 *
 * Pass the same `features` object you give the toolbar and the middleware: with
 * segments disabled the `_Segments` request is skipped entirely, saving a
 * round-trip per page.
 */
export async function getToolbarPropsFromHeaders(
  headers: Headers,
  token: string,
  features?: PreprFeatures,
): Promise<PreprToolbarProps> {
  const resolved = resolveFeatures(features);
  let segments: PreprSegment[] = [];

  if (resolved.segments) {
    try {
      segments = await getPreprEnvironmentSegments(token);
    } catch (error) {
      warnSegmentsFailureOnce(error);
      segments = [];
    }
  }

  return {
    activeSegment: resolved.segments
      ? getActiveSegmentFromHeaders(headers)
      : null,
    activeVariant: resolved.abTesting
      ? getActiveVariantFromHeaders(headers)
      : null,
    segments,
    data: segments,
  };
}
