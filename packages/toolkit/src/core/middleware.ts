import { VERSION } from '../version';
import {
  COOKIE_HUBSPOT,
  COOKIE_PREVIEW_MODE,
  COOKIE_SEGMENT,
  COOKIE_UID,
  COOKIE_VARIANT,
  ONE_YEAR_SECONDS,
  PARAM_HIDE_BAR,
  PARAM_SEGMENT,
  PARAM_VARIANT,
} from './constants';
import { resolveFeatures } from './features';
import type { PreprFeatures } from './types';

const UTM_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_term',
  'utm_content',
  'utm_campaign',
] as const;

/**
 * A cookie the Prepr middleware wants set on the response. The framework
 * wrappers write these for you; with `processPreprRequest` you write them
 * yourself, and must carry over `sameSite` and `secure` or the preview cookies
 * are dropped inside the Prepr editor's iframe.
 */
export interface CookieSpec {
  name: string;
  /** Unencoded; apply `encodeURIComponent` when writing the header. */
  value: string;
  /** Lifetime in seconds. */
  maxAge: number;
  path: string;
  /**
   * Set to `'None'` for cookies that must survive the Prepr editor's
   * cross-site preview iframe — browsers drop the browser-default `Lax`
   * cookies there. Always paired with `secure`, which browsers require for
   * `SameSite=None`.
   */
  sameSite?: 'Strict' | 'Lax' | 'None';
  /** Adds `Secure`. Required by browsers alongside `SameSite=None`. */
  secure?: boolean;
}

/** Hard cap on a forwarded header value, matched to common proxy limits. */
const MAX_HEADER_VALUE_LENGTH = 2048;

/**
 * A v4 UUID for a new visitor id. `crypto.randomUUID` is a global from Node 19
 * on; Node 18 only has `crypto.getRandomValues` there.
 */
function randomUUID(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Stripping control characters is the point of `sanitizeHeaderValue`.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;
// `Headers.set` only accepts byte strings and throws on anything above U+00FF,
// which an ordinary `€` in a UTM tag is. Such characters are percent-encoded as
// UTF-8; a lone surrogate has no encoding and is dropped.
// eslint-disable-next-line no-control-regex
const ABOVE_LATIN_1 = /[^\u0000-\u00ff]/gu;

/**
 * Make a request-derived value safe to hand to `Headers.set()`.
 *
 * Every value forwarded to the Prepr API comes from the visitor — query params,
 * cookies and inbound headers. The runtime `Headers` (undici under Node,
 * workerd on the edge) rejects CR/LF and any character above U+00FF with a
 * `TypeError` rather than sanitizing, so passing one through would take down
 * the whole request with a 500 that any visitor can trigger with a URL.
 *
 * Control characters are stripped rather than escaped: these are Prepr context
 * values (UTM tags, segment ids, a referrer), and none has a legitimate reason
 * to contain one. Over-long values are truncated so an outsized param cannot
 * push the upstream request past a proxy's header limit.
 *
 * Note this is not defence against header injection on its own — an HTTP parser
 * would never deliver a bare CR/LF inside a single header value. It keeps a
 * hostile *URL*, which is entirely attacker-controlled, from crashing the
 * middleware.
 */
function sanitizeHeaderValue(value: string): string {
  const stripped = value
    .replace(CONTROL_CHARACTERS, '')
    .replace(ABOVE_LATIN_1, (char) => {
      try {
        return encodeURIComponent(char);
      } catch {
        return '';
      }
    });
  return stripped.length > MAX_HEADER_VALUE_LENGTH
    ? stripped.slice(0, MAX_HEADER_VALUE_LENGTH)
    : stripped;
}

/** What `processPreprRequest` computed for one request. */
export interface PreprMiddlewareResult {
  /** The request's headers plus the Prepr headers; forward these downstream. */
  requestHeaders: Headers;
  /** Cookies to set on the response. */
  responseCookies: CookieSpec[];
}

/**
 * Serialize a `CookieSpec` into a `Set-Cookie` header value.
 *
 * Shared by every framework wrapper that writes the header itself (Astro,
 * SvelteKit, Nuxt), so the attribute set stays identical across them.
 */
export function serializeCookie(cookie: CookieSpec): string {
  const parts = [
    `${cookie.name}=${encodeURIComponent(cookie.value)}`,
    `Max-Age=${cookie.maxAge}`,
    `Path=${cookie.path}`,
  ];

  if (cookie.sameSite) {
    parts.push(`SameSite=${cookie.sameSite}`);
  }

  if (cookie.secure) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

/** Options for the Prepr middleware of every framework. */
export interface PreprMiddlewareOptions {
  /** Enable preview-mode headers (segment/AB overrides, preview bar). */
  preview?: boolean;
  /**
   * Disable features app-wide. Pass the same object you give the toolbar: a
   * disabled feature injects no header and persists no cookie, whatever the
   * request carries.
   */
  features?: PreprFeatures;
  /** Override the version reported in Prepr-Package (mainly for tests). */
  version?: string;
}

// Works off the standard `Headers` object so no framework cookie jar is needed.
function parseCookies(request: Request): Map<string, string> {
  const cookies = new Map<string, string>();
  const header = request.headers.get('cookie');
  if (!header) return cookies;

  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name) continue;
    // Malformed percent-encoding (e.g. `%zz` from another vendor's cookie on
    // the same domain) must not turn into a visitor-triggerable 500 — same
    // crash class `sanitizeHeaderValue` guards for header values.
    try {
      cookies.set(name, decodeURIComponent(value));
    } catch {
      cookies.set(name, value);
    }
  }

  return cookies;
}

/**
 * Compute the headers to forward to the Prepr API and the cookies to persist,
 * from a standard `Request` alone. Pure and framework-free — the Next.js/Astro
 * wrappers apply `requestHeaders`/`responseCookies` to their own objects.
 */
export function processPreprRequest(
  request: Request,
  opts?: PreprMiddlewareOptions,
): PreprMiddlewareResult {
  return processFrameworkRequest(request, opts);
}

// For wrappers that write the computed headers back onto the request the
// framework hands downstream (Astro, SvelteKit). Setting the computed values is
// not enough: a `Prepr-*` header the client sent and the middleware did not
// compute would stay on that request and reach the Prepr API. Only the wrappers
// call this; it is not re-exported from any entry point.
export function replacePreprHeaders(target: Headers, computed: Headers): void {
  const inbound: string[] = [];
  target.forEach((_value, key) => {
    if (key.toLowerCase().startsWith('prepr-')) inbound.push(key);
  });
  for (const key of inbound) target.delete(key);
  computed.forEach((value, key) => target.set(key, value));
}

// Adds headers to the response a framework handler returned. Some responses
// have immutable headers (`Response.redirect`, a proxied `fetch` response), and
// writing to those throws; they are copied into a new `Response` first. Only
// the wrappers call this; it is not re-exported from any entry point.
export function withResponseHeaders(
  response: Response,
  write: (headers: Headers) => void,
): Response {
  try {
    write(response.headers);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    write(copy.headers);
    return copy;
  }
}

// Same as `processPreprRequest`, plus the framework wrapper to report in
// Prepr-Package. Only the wrappers call this; it is not re-exported from any
// entry point, so the framework tag is never part of the public options.
export function processFrameworkRequest(
  request: Request,
  opts?: PreprMiddlewareOptions,
  framework?: 'nextjs' | 'nuxt' | 'sveltekit' | 'astro',
): PreprMiddlewareResult {
  const requestHeaders = new Headers(request.headers);
  const responseCookies: CookieSpec[] = [];

  // The middleware is the only authority on `Prepr-*`. Everything below is
  // derived from the request's cookies, query params and connection headers, so
  // anything a client sent under this prefix is dropped first — otherwise a
  // visitor could spoof `Prepr-Visitor-IP` to poison analytics, or set
  // `Prepr-Segments` / `Prepr-Preview-Bar` to select personalization behind the
  // back of the `features` gate the consumer configured.
  //
  // Collected before deleting: mutating a `Headers` mid-iteration is not safe.
  const inboundPreprHeaders: string[] = [];
  requestHeaders.forEach((_value, key) => {
    if (key.toLowerCase().startsWith('prepr-')) {
      inboundPreprHeaders.push(key);
    }
  });
  for (const key of inboundPreprHeaders) {
    requestHeaders.delete(key);
  }
  const requestCookies = parseCookies(request);
  const url = new URL(request.url);
  const searchParams = url.searchParams;

  // Preview cookies have to survive the editor's cross-site iframe, which
  // needs `SameSite=None; Secure` — and browsers reject `Secure` off HTTPS.
  // Behind a proxy the origin request is often plain HTTP, so trust
  // `x-forwarded-proto` when it is present.
  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim();
  // Compared case-insensitively: proxies do not normalize the value, and some
  // send `HTTPS`.
  const isSecure = forwardedProto
    ? forwardedProto.toLowerCase() === 'https'
    : url.protocol === 'https:';
  const crossSite: Pick<CookieSpec, 'sameSite' | 'secure'> = isSecure
    ? { sameSite: 'None', secure: true }
    : {};

  for (const key of UTM_PARAMS) {
    const value = searchParams.get(key);
    if (value !== null) {
      requestHeaders.set(`Prepr-Context-${key}`, sanitizeHeaderValue(value));
    }
  }

  const referer = request.headers.get('referer');
  if (referer) {
    requestHeaders.set(
      'Prepr-Context-initial_referral',
      sanitizeHeaderValue(referer),
    );
  }

  // The API does device detection off the standard User-Agent header, so the
  // visitor's value is forwarded under that name, not a `Prepr-*` alias.
  const userAgent = request.headers.get('user-agent');
  if (userAgent) {
    requestHeaders.set('User-Agent', sanitizeHeaderValue(userAgent));
  }

  // `<package>@<version>` first, then `; key=value` pairs, so a parser that
  // only knows the original bare form still reads the version. Every value is
  // toolkit-controlled, never request-derived.
  const packageParts = [`@preprio/toolkit@${opts?.version ?? VERSION}`];
  if (framework) packageParts.push(`framework=${framework}`);
  packageParts.push(`preview=${opts?.preview ? 'true' : 'false'}`);
  requestHeaders.set('Prepr-Package', packageParts.join('; '));

  // Cf-Connecting-Ip wins over x-real-ip.
  const ip =
    request.headers.get('Cf-Connecting-Ip') ?? request.headers.get('x-real-ip');
  if (ip) {
    requestHeaders.set('Prepr-Visitor-IP', sanitizeHeaderValue(ip));
  }

  const hutkCookie = requestCookies.get(COOKIE_HUBSPOT);
  if (hutkCookie) {
    requestHeaders.set('Prepr-Hubspot-Id', sanitizeHeaderValue(hutkCookie));
  }

  // Cookie-sourced, so visitor-controlled: without sanitizing, a CR/LF smuggled
  // into the cookie value makes `Headers.set` throw and 500s the request.
  let uid = sanitizeHeaderValue(requestCookies.get(COOKIE_UID) ?? '');
  if (!uid) {
    uid = randomUUID();
    responseCookies.push({
      name: COOKIE_UID,
      value: uid,
      maxAge: ONE_YEAR_SECONDS,
      path: '/',
      // A preview runs inside the Prepr editor's cross-site iframe, where the
      // browser drops a cookie without these attributes. Every preview request
      // would then mint a new visitor id and create a new customer profile.
      // Production cookies keep the browser defaults.
      ...(opts?.preview ? crossSite : {}),
    });
    requestHeaders.set('Prepr-Customer-Id-Created', 'true');
  }
  requestHeaders.set('Prepr-Customer-Id', uid);

  if (!opts?.preview) {
    return { requestHeaders, responseCookies };
  }

  const features = resolveFeatures(opts?.features);

  // Preview query params outrank the cookie: the CMS dashboard iframes the site
  // and drives segments purely via params, whatever the browser cookie says.
  // A disabled feature's param does not count — it is ignored below, so letting
  // it override the preview cookie would enable preview for nothing.
  const hasPreviewParams =
    (features.segments && searchParams.has(PARAM_SEGMENT)) ||
    (features.abTesting && searchParams.has(PARAM_VARIANT));

  if (!hasPreviewParams) {
    const previewModeCookie = requestCookies.get(COOKIE_PREVIEW_MODE);
    const previewModeEnabled = previewModeCookie !== 'false';
    if (!previewModeEnabled) {
      return { requestHeaders, responseCookies };
    }
  }

  requestHeaders.set('Prepr-Preview-Bar', 'true');

  // prepr_hide_bar=true means the page runs in the live preview iframe, where cookies
  // must be ignored entirely — segments/variants come only from query params.
  const isLivePreview = searchParams.get(PARAM_HIDE_BAR) === 'true';

  // Seed Prepr-Preview-Mode server-side when it is absent.
  //
  // The toolbar writes this cookie itself, but only as a side effect of a
  // previewMode *transition*. Inside the editor's cross-site iframe the
  // browser can drop that write, and the toolbar would then remount as
  // previewMode:false, the editor's `prepr:initVE` would flip it to true, and
  // the resulting transition would reload the page — over and over. Writing it
  // here means the toolbar mounts already in preview mode and initVE is a
  // no-op.
  if (!isLivePreview && !requestCookies.has(COOKIE_PREVIEW_MODE)) {
    responseCookies.push({
      name: COOKIE_PREVIEW_MODE,
      value: 'true',
      maxAge: ONE_YEAR_SECONDS,
      path: '/',
      ...crossSite,
    });
  }

  if (!isLivePreview) {
    const segmentCookie = features.segments
      ? requestCookies.get(COOKIE_SEGMENT)
      : undefined;
    if (segmentCookie) {
      requestHeaders.set('Prepr-Segments', sanitizeHeaderValue(segmentCookie));
    }

    const abCookie = features.abTesting
      ? requestCookies.get(COOKIE_VARIANT)
      : undefined;
    if (abCookie) {
      requestHeaders.set('Prepr-ABtesting', sanitizeHeaderValue(abCookie));
    }
  }

  const previewAb = features.abTesting ? searchParams.get(PARAM_VARIANT) : null;
  if (previewAb !== null) {
    requestHeaders.set('Prepr-ABtesting', sanitizeHeaderValue(previewAb));
    if (!isLivePreview) {
      responseCookies.push({
        name: COOKIE_VARIANT,
        value: previewAb,
        maxAge: ONE_YEAR_SECONDS,
        path: '/',
        ...crossSite,
      });
    }
  }

  const previewSegment = features.segments
    ? searchParams.get(PARAM_SEGMENT)
    : null;
  if (previewSegment !== null) {
    requestHeaders.set('Prepr-Segments', sanitizeHeaderValue(previewSegment));
    if (!isLivePreview) {
      responseCookies.push({
        name: COOKIE_SEGMENT,
        value: previewSegment,
        maxAge: ONE_YEAR_SECONDS,
        path: '/',
        ...crossSite,
      });
    }
  }

  return { requestHeaders, responseCookies };
}
