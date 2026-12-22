import { createVerify, generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';

import type { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Env } from '../../config/env.schema.js';
import type { DbService } from '../../db/db.service.js';
import { PushService, type PushMessage } from './push.service.js';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

const FCM_ENV = {
  FCM_PROJECT_ID: 'mm-test',
  FCM_CLIENT_EMAIL: 'push@mm-test.iam.gserviceaccount.com',
  // As a one-line env file carries it: literal "\n".
  FCM_PRIVATE_KEY: rsa.privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString()
    .replace(/\n/g, '\\n'),
};

const APNS_ENV = {
  APNS_KEY_ID: 'ABC123DEFG',
  APNS_TEAM_ID: 'TEAM123456',
  APNS_PRIVATE_KEY: ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  APNS_BUNDLE_ID: 'com.example.mm',
  APNS_PRODUCTION: false,
};

const message: PushMessage = {
  title: 'A capsule has arrived',
  body: 'Meera left you a message.',
  link: 'mm://received-capsules/0190',
};

function service(env: Record<string, unknown>) {
  const config = { get: (k: string) => env[k] } as unknown as ConfigService<Env, true>;
  return new PushService({} as DbService, config);
}

const jsonResponse = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

describe('PushService', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('skips a provider that is not configured, without a network call', async () => {
    const push = service({});
    expect(push.configured).toEqual({ fcm: false, apns: false });

    await expect(push.sendFcm('t', message)).resolves.toBe('skipped');
    await expect(push.sendApns('t', null, message)).resolves.toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('FCM', () => {
    const oauthOk = () => jsonResponse(200, { access_token: 'ya29.token', expires_in: 3600 });

    it('mints a signed service-account assertion and sends the message', async () => {
      fetchMock.mockResolvedValueOnce(oauthOk()).mockResolvedValueOnce(jsonResponse(200, {}));
      const push = service(FCM_ENV);

      await expect(push.sendFcm('device-token', message)).resolves.toBe('sent');

      // The OAuth exchange: an RS256 JWT the service account's key verifies.
      const [tokenUrl, tokenInit] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(tokenUrl).toBe('https://oauth2.googleapis.com/token');
      const assertion = new URLSearchParams(tokenInit.body as string).get('assertion')!;
      const [h, p, s] = assertion.split('.');
      const ok = createVerify('RSA-SHA256')
        .update(`${h}.${p}`)
        .verify(rsa.publicKey, Buffer.from(s, 'base64url'));
      expect(ok).toBe(true);
      expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toMatchObject({
        iss: FCM_ENV.FCM_CLIENT_EMAIL,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
      });

      // The send: bearer token, the device, and only title/body/link.
      const [sendUrl, sendInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(sendUrl).toBe('https://fcm.googleapis.com/v1/projects/mm-test/messages:send');
      expect((sendInit.headers as Record<string, string>).authorization).toBe('Bearer ya29.token');
      const sent = JSON.parse(sendInit.body as string);
      expect(sent.message.token).toBe('device-token');
      expect(sent.message.notification).toEqual({ title: message.title, body: message.body });
      expect(sent.message.data).toEqual({ link: message.link });
    });

    it('Backend-49: a data push is data only, priority high, with the TTL, and no notification block', async () => {
      fetchMock.mockResolvedValueOnce(oauthOk()).mockResolvedValueOnce(jsonResponse(200, {}));
      const push = service(FCM_ENV);
      const data = { kind: 'call', callId: 'c1', chatId: 'h1', type: 'video', caller: '{"name":"Anu"}' };

      await expect(push.sendFcmData('device-token', { data, ttlSeconds: 45 })).resolves.toBe('sent');

      const body = JSON.parse((fetchMock.mock.calls[1] as [string, RequestInit])[1].body as string);
      expect(body.message.token).toBe('device-token');
      expect(body.message.data).toEqual(data);
      expect(body.message.notification).toBeUndefined();
      expect(body.message.android).toEqual({ priority: 'high', ttl: '45s' });
      expect(body.message.apns.headers['apns-push-type']).toBe('background');
      const expiry = Number(body.message.apns.headers['apns-expiration']);
      expect(expiry - Math.floor(Date.now() / 1000)).toBeGreaterThanOrEqual(44);
      expect(expiry - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(45);
    });

    it('Backend-49: a gone token on a data push is dead', async () => {
      fetchMock
        .mockResolvedValueOnce(oauthOk())
        .mockResolvedValueOnce(jsonResponse(404, { error: { status: 'NOT_FOUND', message: 'UNREGISTERED' } }));
      await expect(service(FCM_ENV).sendFcmData('gone', { data: { kind: 'call' }, ttlSeconds: 45 })).resolves.toBe('dead');
    });

    it('reuses the access token while it is fresh', async () => {
      fetchMock
        .mockResolvedValueOnce(oauthOk())
        .mockResolvedValueOnce(jsonResponse(200, {}))
        .mockResolvedValueOnce(jsonResponse(200, {}));
      const push = service(FCM_ENV);

      await push.sendFcm('a', message);
      await push.sendFcm('b', message);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it.each([
      [404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, 'dead'],
      [400, { error: { status: 'INVALID_ARGUMENT', details: [{ errorCode: 'UNREGISTERED' }] } }, 'dead'],
      [400, { error: { message: 'The registration token is not a valid FCM registration token' } }, 'dead'],
      [500, { error: { status: 'INTERNAL' } }, 'failed'],
      [429, { error: { status: 'RESOURCE_EXHAUSTED' } }, 'failed'],
    ])('FCM %i → %s', async (status, body, expected) => {
      fetchMock.mockResolvedValueOnce(oauthOk()).mockResolvedValueOnce(jsonResponse(status, body));
      await expect(service(FCM_ENV).sendFcm('t', message)).resolves.toBe(expected);
    });
  });

  describe('APNs', () => {
    class FakeApple extends PushService {
      calls: { token: string; topic: string; payload: unknown }[] = [];
      reply = { status: 200, body: '' };
      protected override async apnsRequest(token: string, topic: string, payload: unknown) {
        this.calls.push({ token, topic, payload });
        return this.reply;
      }
      jwt() {
        return (this as unknown as { apnsToken(): string }).apnsToken();
      }
    }

    const apple = () => {
      const config = { get: (k: string) => (APNS_ENV as Record<string, unknown>)[k] };
      return new FakeApple({} as DbService, config as unknown as ConfigService<Env, true>);
    };

    it('sends an alert with the link to the bundle topic', async () => {
      const push = apple();
      await expect(push.sendApns('apns-token', null, message)).resolves.toBe('sent');

      expect(push.calls[0].topic).toBe('com.example.mm');
      expect(push.calls[0].payload).toEqual({
        aps: { alert: { title: message.title, body: message.body }, sound: 'default' },
        link: message.link,
      });
    });

    it('uses the device’s own bundle id when it registered one', async () => {
      const push = apple();
      await push.sendApns('apns-token', 'com.example.mm.beta', message);
      expect(push.calls[0].topic).toBe('com.example.mm.beta');
    });

    it('signs an ES256 provider token with the key id and team', () => {
      const [h, p, s] = apple().jwt().split('.');
      expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({
        alg: 'ES256',
        kid: 'ABC123DEFG',
      });
      expect(JSON.parse(Buffer.from(p, 'base64url').toString()).iss).toBe('TEAM123456');
      const ok = cryptoVerify(
        'sha256',
        Buffer.from(`${h}.${p}`),
        { key: ec.publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(s, 'base64url'),
      );
      expect(ok).toBe(true);
    });

    it.each([
      [410, '{"reason":"Unregistered"}', 'dead'],
      [400, '{"reason":"BadDeviceToken"}', 'dead'],
      [400, '{"reason":"PayloadTooLarge"}', 'failed'],
      [429, '{"reason":"TooManyRequests"}', 'failed'],
      [503, '', 'failed'],
    ])('APNs %i %s → %s', async (status, body, expected) => {
      const push = apple();
      push.reply = { status, body };
      await expect(push.sendApns('t', null, message)).resolves.toBe(expected);
    });
  });
});
