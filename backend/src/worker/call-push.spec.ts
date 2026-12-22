import { describe, expect, it } from 'vitest';

import { callRingPush, CALL_RING_TTL_SECONDS, missedCallPushes } from './call-push.handler.js';

const ring = {
  user_id: 'u2',
  chat_id: 'chat1',
  chat_kind: 'direct' as const,
  chat_title: null,
  call_type: 'video' as const,
  caller_id: 'u1',
  caller_name: 'Anu',
  caller_avatar_key: 'avatars/u1.jpg',
};

const missed = {
  user_id: 'u2',
  muted: false,
  chat_id: 'chat1',
  chat_kind: 'direct' as const,
  chat_title: null,
  call_type: 'video' as const,
  end_reason: 'cancelled',
  caller_name: 'Anu',
};

describe('call pushes (Backend-49)', () => {
  it('the ringing push: kind call, ids, type, caller as JSON (name and photo only), 45 s', () => {
    const p = callRingPush('call1', ring, 'https://signed/a.jpg');
    expect(p.ttlSeconds).toBe(CALL_RING_TTL_SECONDS);
    expect(CALL_RING_TTL_SECONDS).toBe(45);
    expect(p.data).toEqual({
      kind: 'call',
      callId: 'call1',
      chatId: 'chat1',
      chatKind: 'direct',
      type: 'video',
      caller: JSON.stringify({ id: 'u1', name: 'Anu', avatarUrl: 'https://signed/a.jpg' }),
    });
    for (const v of Object.values(p.data)) expect(typeof v).toBe('string');
    expect(p.apnsAlert).toMatchObject({ title: 'Anu', body: 'Incoming video call', collapseKey: 'call-call1' });
  });

  it('a group ring names the group', () => {
    const p = callRingPush('call1', { ...ring, chat_kind: 'group', chat_title: 'Cousins', call_type: 'voice' }, null);
    expect(p.data.chatTitle).toBe('Cousins');
    expect(p.apnsAlert).toMatchObject({ title: 'Anu @ Cousins', body: 'Incoming voice call' });
  });

  it('missed: a silent stop-ringing push and "Missed video call from Anu"', () => {
    const { stop, notice } = missedCallPushes('call1', missed);
    expect(stop).toEqual({
      data: { kind: 'call.ended', callId: 'call1', chatId: 'chat1', endReason: 'cancelled' },
      ttlSeconds: 45,
    });
    expect(notice).toEqual({
      title: 'Anu',
      body: 'Missed video call from Anu',
      link: 'mm://chats/chat1',
      collapseKey: 'call-call1',
      data: { kind: 'call_missed', callId: 'call1', chatId: 'chat1' },
    });
  });

  it('missed in a muted chat: the stop push only, no notification', () => {
    const { stop, notice } = missedCallPushes('call1', { ...missed, muted: true });
    expect(stop.data.kind).toBe('call.ended');
    expect(notice).toBeNull();
  });

  it('missed in a group: titled with the group', () => {
    const { notice } = missedCallPushes('call1', { ...missed, chat_kind: 'group', chat_title: 'Cousins', call_type: 'voice' });
    expect(notice).toMatchObject({ title: 'Cousins', body: 'Missed voice call from Anu' });
  });
});
