import { NextResponse, type NextRequest } from 'next/server';

import { isTokenShaped, PRIVATE_HEADERS, relay } from '@/lib/open-api';

/**
 * Start a reply attachment upload (BE-26), relayed to
 * `POST /api/v1/open/{token}/uploads`. The API decides type, size, rate limit
 * and quota; its refusal messages carry nothing about the token and are
 * passed through so the page can say what went wrong.
 */
export async function POST(request: NextRequest, ctx: RouteContext<'/open/[token]/uploads'>) {
  const { token } = await ctx.params;
  if (!isTokenShaped(token)) {
    return NextResponse.json({ available: false }, { status: 404, headers: PRIVATE_HEADERS });
  }

  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== 'object') {
    return NextResponse.json({ message: 'Invalid request' }, { status: 400, headers: PRIVATE_HEADERS });
  }

  const { status, body } = await relay(`${encodeURIComponent(token)}/uploads`, {
    method: 'POST',
    body: payload,
  });

  if (status === 404) {
    return NextResponse.json({ available: false }, { status: 404, headers: PRIVATE_HEADERS });
  }
  return NextResponse.json(body, { status, headers: PRIVATE_HEADERS });
}
