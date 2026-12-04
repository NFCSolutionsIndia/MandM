import { NextResponse, type NextRequest } from 'next/server';

import { isTokenShaped, PRIVATE_HEADERS, relay } from '@/lib/open-api';

/** The API's own limit on a reply (`replySchema`). */
const MAX_REPLY = 20_000;

/**
 * A reply from the recipient to the sender (BE-24), relayed to
 * `POST /api/v1/open/{token}/reply`, with an optional `mediaId` from the
 * page's own upload (BE-26).
 */
export async function POST(
  request: NextRequest,
  ctx: RouteContext<'/open/[token]/reply'>,
) {
  const { token } = await ctx.params;

  if (!isTokenShaped(token)) {
    return NextResponse.json({ sent: false }, { status: 404, headers: PRIVATE_HEADERS });
  }

  const payload = (await request.json().catch(() => null)) as {
    body?: unknown;
    mediaId?: unknown;
  } | null;
  const text = typeof payload?.body === 'string' ? payload.body.trim() : '';
  const mediaId = typeof payload?.mediaId === 'string' ? payload.mediaId : undefined;

  // Words, an attachment (BE-26), or both.
  if ((text.length === 0 && !mediaId) || text.length > MAX_REPLY) {
    return NextResponse.json({ sent: false }, { status: 400, headers: PRIVATE_HEADERS });
  }

  const { status } = await relay(`${encodeURIComponent(token)}/reply`, {
    method: 'POST',
    body: { ...(text ? { body: text } : {}), ...(mediaId ? { mediaId } : {}) },
  });

  if (status === 201) {
    return NextResponse.json({ sent: true }, { status: 201, headers: PRIVATE_HEADERS });
  }
  if (status === 404) {
    return NextResponse.json({ sent: false }, { status: 404, headers: PRIVATE_HEADERS });
  }
  // The attachment was refused (used already, or not from this link).
  if (status === 400) {
    return NextResponse.json({ sent: false }, { status: 400, headers: PRIVATE_HEADERS });
  }
  return NextResponse.json({ sent: false }, { status: 502, headers: PRIVATE_HEADERS });
}
