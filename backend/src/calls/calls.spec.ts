import { createHash } from 'node:crypto';

import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Env } from '../config/env.schema.js';
import { callOutcome } from './calls.dto.js';
import { CALL_TOKEN_TTL_SECONDS, LiveKitService } from './livekit.service.js';

const KEY = 'APIunitTestKey';
const SECRET = 'unit-test-secret-that-is-long-enough-for-hs256';

const config = (values: Partial<Record<keyof Env, string>>) =>
  ({ get: (k: keyof Env) => values[k] }) as unknown as ConfigService<Env, true>;

const livekit = () =>
  new LiveKitService(config({ LIVEKIT_URL: 'wss://mm.livekit.test', LIVEKIT_API_KEY: KEY, LIVEKIT_API_SECRET: SECRET }));

const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString('utf8'));

/** What LiveKit sends: a JWT signed with our key and secret, carrying the body's SHA-256. */
async function signed(body: string, secret = SECRET) {
  const at = new AccessToken(KEY, secret, { ttl: 60 });
  at.sha256 = createHash('sha256').update(body).digest('base64');
  return at.toJwt();
}

describe('LiveKit (Backend-48)', () => {
  it('signs a 10-minute token for one room and one identity', async () => {
    const jwt = await livekit().token('call_abc', 'user-1');
    const c = claims(jwt);
    expect(c.sub).toBe('user-1');
    expect(c.iss).toBe(KEY);
    expect(c.exp - c.nbf).toBe(CALL_TOKEN_TTL_SECONDS);
    expect(c.video).toMatchObject({ room: 'call_abc', roomJoin: true, canPublish: true, canSubscribe: true });
  });

  it('accepts a webhook signed for exactly this body, and refuses anything else', async () => {
    const body = JSON.stringify({
      event: 'participant_left', id: 'EV_1', createdAt: '1',
      room: { name: 'call_abc' }, participant: { identity: 'user-1' },
    });
    await expect(livekit().receive(body, await signed(body))).resolves.toEqual({
      event: 'participant_left', room: 'call_abc', identity: 'user-1',
    });
    await expect(livekit().receive(`${body} `, await signed(body))).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(livekit().receive(body, await signed(body, 'another-secret-also-long-enough-123'))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(livekit().receive(body, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('without configuration, calls are 503 and room clean-up does nothing', async () => {
    const off = new LiveKitService(config({}));
    expect(off.configured).toBe(false);
    expect(() => off.assertConfigured()).toThrow(ServiceUnavailableException);
    await expect(off.token('call_abc', 'user-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(off.closeRoom('call_abc')).resolves.toBeUndefined();
  });
});

describe('closing a room on LiveKit Cloud', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('"does not exist" right after a removal: tried again in the background until it closes', async () => {
    vi.useFakeTimers();
    const del = vi
      .spyOn(RoomServiceClient.prototype, 'deleteRoom')
      .mockRejectedValueOnce(new Error('requested room does not exist'))
      .mockResolvedValueOnce(undefined);
    await livekit().closeRoom('call_abc');
    expect(del).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(del).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(del).toHaveBeenCalledTimes(2);
  });

  it('a room that really does not exist: two more tries, then it gives up', async () => {
    vi.useFakeTimers();
    const del = vi.spyOn(RoomServiceClient.prototype, 'deleteRoom').mockRejectedValue(new Error('requested room does not exist'));
    await livekit().closeRoom('call_abc');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(del).toHaveBeenCalledTimes(3);
  });

  it('any other error is logged once, not retried', async () => {
    vi.useFakeTimers();
    const del = vi.spyOn(RoomServiceClient.prototype, 'deleteRoom').mockRejectedValue(new Error('network down'));
    await expect(livekit().closeRoom('call_abc')).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(del).toHaveBeenCalledTimes(1);
  });
});

describe('call history outcome (Backend-48)', () => {
  const base = { answered: false, endReason: 'missed', myState: 'joined', iJoined: false };

  it('outgoing: answered, declined, missed, otherwise cancelled', () => {
    expect(callOutcome({ ...base, outgoing: true, answered: true, endReason: 'completed' })).toBe('answered');
    expect(callOutcome({ ...base, outgoing: true, endReason: 'declined' })).toBe('declined');
    expect(callOutcome({ ...base, outgoing: true, endReason: 'missed' })).toBe('missed');
    expect(callOutcome({ ...base, outgoing: true, endReason: 'cancelled' })).toBe('cancelled');
    expect(callOutcome({ ...base, outgoing: true, endReason: 'failed' })).toBe('cancelled');
  });

  it('incoming: answered if I joined, declined if I said no, otherwise missed', () => {
    expect(callOutcome({ ...base, outgoing: false, answered: true, iJoined: true })).toBe('answered');
    expect(callOutcome({ ...base, outgoing: false, answered: true, myState: 'missed' })).toBe('missed');
    expect(callOutcome({ ...base, outgoing: false, myState: 'declined', endReason: 'declined' })).toBe('declined');
    expect(callOutcome({ ...base, outgoing: false, myState: 'missed', endReason: 'cancelled' })).toBe('missed');
  });
});
