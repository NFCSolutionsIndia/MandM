import 'server-only';

/**
 * The recipient's side of the API, called from this server only (BE-24).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  The browser talks to this origin, never to the API directly.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Same origin means no CORS to open on the API, and the token in the URL goes
 * nowhere but here and the API. Nothing on this path logs a URL: the token is
 * the whole credential to somebody's message.
 */

const API_URL = process.env.MM_API_URL ?? 'http://127.0.0.1:3000';

/**
 * What an access token looks like: 32 random bytes, base64url, 43 characters.
 * Checked loosely (16–128) so a future format change is not a silent outage,
 * and strictly enough that nothing but a token reaches the API path.
 */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

export function isTokenShaped(token: string): boolean {
  return TOKEN_SHAPE.test(token);
}

export interface Relayed {
  status: number;
  body: unknown;
}

/** One call to `/api/v1/open/...`, with every failure turned into a status. */
export async function relay(
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
): Promise<Relayed> {
  try {
    const response = await fetch(`${API_URL}/api/v1/open/${path}`, {
      method: init.method,
      headers: {
        accept: 'application/json',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: 'no-store',
      // Signing every photo's URLs takes a moment; a hung API should not.
      signal: AbortSignal.timeout(15_000),
    });

    const body = await response.json().catch(() => null);
    return { status: response.status, body };
  } catch {
    // Deliberately no detail: the error could carry the URL, and the URL
    // carries the token.
    return { status: 502, body: null };
  }
}

/** Headers on every response under /open, including errors. */
export const PRIVATE_HEADERS = {
  'cache-control': 'no-store, max-age=0',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
} as const;
