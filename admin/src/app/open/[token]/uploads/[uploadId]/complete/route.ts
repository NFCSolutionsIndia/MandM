import { NextResponse, type NextRequest } from 'next/server';

import { isTokenShaped, PRIVATE_HEADERS, relay } from '@/lib/open-api';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Confirm a reply attachment landed (BE-26). The API asks the store. */
export async function POST(
  request: NextRequest,
  ctx: RouteContext<'/open/[token]/uploads/[uploadId]/complete'>,
) {
  const { token, uploadId } = await ctx.params;
  if (!isTokenShaped(token) || !UUID.test(uploadId)) {
    return NextResponse.json({ available: false }, { status: 404, headers: PRIVATE_HEADERS });
  }

  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== 'object') {
    return NextResponse.json({ message: 'Invalid request' }, { status: 400, headers: PRIVATE_HEADERS });
  }

  const { status, body } = await relay(
    `${encodeURIComponent(token)}/uploads/${uploadId}/complete`,
    { method: 'POST', body: payload },
  );

  if (status === 404) {
    return NextResponse.json({ available: false }, { status: 404, headers: PRIVATE_HEADERS });
  }
  return NextResponse.json(body, { status, headers: PRIVATE_HEADERS });
}
