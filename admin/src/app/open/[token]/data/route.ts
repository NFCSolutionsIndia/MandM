import { NextResponse, type NextRequest } from 'next/server';

import { isTokenShaped, PRIVATE_HEADERS, relay } from '@/lib/open-api';

/**
 * The capsule, for the page's own script (BE-24).
 *
 * Called by the browser after the page loads, never while rendering it: link
 * scanners in mail clients and chat link previews fetch the page without
 * running scripts, so they cannot record somebody's "first opening".
 *
 * Every refusal is the same 404, exactly as the API gives it: unknown,
 * revoked and not-yet-delivered tokens must look identical.
 */
export async function GET(
  _request: NextRequest,
  ctx: RouteContext<'/open/[token]/data'>,
) {
  const { token } = await ctx.params;

  if (!isTokenShaped(token)) {
    return NextResponse.json({ available: false }, { status: 404, headers: PRIVATE_HEADERS });
  }

  const { status, body } = await relay(encodeURIComponent(token), { method: 'GET' });

  if (status === 200) {
    return NextResponse.json(body, { headers: PRIVATE_HEADERS });
  }
  if (status === 404) {
    return NextResponse.json({ available: false }, { status: 404, headers: PRIVATE_HEADERS });
  }
  return NextResponse.json({ available: null }, { status: 502, headers: PRIVATE_HEADERS });
}
