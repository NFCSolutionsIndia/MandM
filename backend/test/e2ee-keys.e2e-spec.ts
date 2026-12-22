import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { WebSocket } from 'ws';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { CHAT_WS_PATH } from '../src/chats/chat.gateway.js';
import {
  devicePayload,
  fallbackKeyPayload,
  oneTimeKeyPayload,
  verifySignature,
} from '../src/e2ee/e2ee-keys.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-51: the E2EE key directory (D-24). Real Ed25519 / X25519 keys,
 * signed the way vodozemac's Account::sign does (Docs/development/E2EE_KEYS.md).
 *
 *   Asha ── vault ── Bina, Dev      (family; Asha–Bina direct chat)
 *   Bina ── vault ── Carl           (Asha and Carl share only group G)
 *   Group G (by Bina): Asha, Bina, Carl
 *   Asha blocks Dev. Xena shares nothing with anyone.
 */

type User = { token: string; id: string };
type Frame = Record<string, unknown> & { type: string };

class Phone {
  readonly frames: Frame[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => this.frames.push(JSON.parse(data.toString()) as Frame));
  }
  static open(base: string, token: string): Promise<Phone> {
    const ws = new WebSocket(`${base}${CHAT_WS_PATH}`, { headers: { Authorization: `Bearer ${token}` } });
    const phone = new Phone(ws);
    return new Promise((resolve, reject) => {
      ws.once('open', () => resolve(phone));
      ws.once('error', reject);
    });
  }
  async next(match: (f: Frame) => boolean, timeoutMs = 3_000): Promise<Frame> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const i = this.frames.findIndex(match);
      if (i >= 0) return this.frames.splice(i, 1)[0]!;
      if (Date.now() > until) throw new Error(`no matching frame; had ${JSON.stringify(this.frames)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  async none(match: (f: Frame) => boolean, waitMs = 300) {
    await new Promise((r) => setTimeout(r, waitMs));
    expect(this.frames.filter(match)).toEqual([]);
  }
  close() {
    this.ws.close();
  }
}

/** As vodozemac encodes: unpadded standard base64. */
const b64 = (buf: Buffer) => buf.toString('base64').replace(/=+$/, '');

/** A phone's vodozemac account, as far as the server can tell: an Ed25519 signing key and Curve25519 keys. */
class Device {
  private readonly ed = generateKeyPairSync('ed25519');
  readonly signingKey = b64(Buffer.from(this.ed.publicKey.export({ format: 'jwk' }).x!, 'base64url'));
  readonly identityKey = curveKey();
  private next = 1;
  constructor(readonly userId: string, readonly deviceId: string) {}

  sign(payload: string) {
    return b64(sign(null, Buffer.from(payload, 'utf8'), this.ed.privateKey));
  }
  keyId() {
    const id = Buffer.alloc(8);
    id.writeBigUInt64BE(BigInt(this.next++));
    return b64(id);
  }
  fallback(keyId = this.keyId(), key = curveKey()) {
    return { keyId, key, signature: this.sign(fallbackKeyPayload(this.userId, this.deviceId, keyId, key)) };
  }
  oneTimeKeys(n: number) {
    return Array.from({ length: n }, () => {
      const keyId = this.keyId();
      const key = curveKey();
      return { keyId, key, signature: this.sign(oneTimeKeyPayload(this.userId, this.deviceId, keyId, key)) };
    });
  }
  body(fallback = this.fallback()) {
    return {
      deviceId: this.deviceId,
      identityKey: this.identityKey,
      signingKey: this.signingKey,
      signature: this.sign(devicePayload(this.userId, this.deviceId, this.identityKey, this.signingKey)),
      fallbackKey: fallback,
    };
  }
}

function curveKey() {
  const { publicKey } = generateKeyPairSync('x25519');
  return b64(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'));
}

type Claimed = {
  userId: string;
  device: { deviceId: string; identityKey: string; signingKey: string; signature: string; keysChangedAt: string } | null;
  oneTimeKey: { keyId: string; key: string; signature: string; fallback: boolean } | null;
};

describe('E2EE key directory (Backend-51)', () => {
  let app: INestApplication;
  let harness: Harness;
  let base: string;
  const phones: Phone[] = [];

  const CODE = '424242';
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const http = () => request(app.getHttpServer());
  const as = (u: User) => ({
    get: (p: string) => http().get(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
    post: (p: string, body: object = {}) =>
      http().post(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    put: (p: string, body: object) => http().put(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });

  let asha: User, bina: User, carl: User, dev: User, xena: User;
  let ab: string, g: string;
  let ashaPhone1: Device;
  let binaPhone: Phone, carlPhone: Phone, xenaPhone: Phone, devPhone: Phone;

  async function signUp(email: string, name: string): Promise<User> {
    await q(
      `INSERT INTO email_otps (id, email, code_hash, expires_at)
       VALUES (uuid_generate_v7(), $1, $2, now() + interval '10 minutes')`,
      [email, hashToken(CODE)],
    );
    const res = await http().post('/api/v1/auth/verify').send({ email, code: CODE }).expect(200);
    await q(`UPDATE users SET name = $2 WHERE id = $1`, [res.body.user.id, name]);
    return { token: res.body.accessToken, id: res.body.user.id };
  }

  async function vault(owner: User, ...others: User[]) {
    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, 'Family') RETURNING id`,
      [owner.id],
    );
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0].id, owner.id]);
    for (const o of others) {
      await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'contributor')`, [rows[0].id, o.id]);
    }
  }

  const open = async (u: User) => {
    const p = await Phone.open(base, u.token);
    phones.push(p);
    await p.next((f) => f.type === 'hello');
    return p;
  };

  const claim = (u: User, ...targets: User[]) => as(u).post('/e2ee/claim', { userIds: targets.map((t) => t.id) });
  const claimOne = async (u: User, target: User) => {
    const res = await claim(u, target).expect(200);
    return (res.body.keys as Claimed[])[0]!;
  };
  const count = async (u: User) => (await as(u).get('/e2ee/one-time-keys/count').expect(200)).body.count as number;
  const isKeysChanged = (userId: string) => (f: Frame) => f.type === 'e2ee.keys_changed' && f.userId === userId;

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    delete process.env.REDIS_URL;
    harness = await connect();
    await resetDatabase(harness.ownerPool);

    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.listen(0, '127.0.0.1');
    base = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    carl = await signUp('carl@example.com', 'Carl');
    dev = await signUp('dev@example.com', 'Dev');
    xena = await signUp('xena@example.com', 'Xena');
    await vault(asha, bina, dev);
    await vault(bina, carl);
    await vault(xena);

    ab = (await as(asha).post('/chats/direct', { userId: bina.id }).expect(200)).body.chat.id;
    await as(asha).post('/chats/direct', { userId: dev.id }).expect(200);
    g = (await as(bina).post('/chats/groups', { title: 'G', memberIds: [asha.id, carl.id] }).expect(201)).body.id;
    await as(asha).post(`/users/${dev.id}/block`).expect(204);

    binaPhone = await open(bina);
    carlPhone = await open(carl);
    xenaPhone = await open(xena);
    devPhone = await open(dev);
    ashaPhone1 = new Device(asha.id, 'ASHA_PHONE_1');
  }, 120_000);

  afterAll(async () => {
    for (const p of phones) p.close();
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── Uploading keys ─────────────────────────────────────────────────────

  it('Asha publishes her keys: 200; Bina (direct chat) and Carl (group) hear e2ee.keys_changed, first keys', async () => {
    const res = await as(asha).put('/e2ee/keys', ashaPhone1.body()).expect(200);
    expect(res.body).toMatchObject({ deviceId: 'ASHA_PHONE_1', changed: true });
    for (const p of [binaPhone, carlPhone]) {
      expect(await p.next(isKeysChanged(asha.id))).toMatchObject({ firstKeys: true, keysChangedAt: res.body.keysChangedAt });
    }
    // Xena shares nothing; Dev is blocked.
    await xenaPhone.none(isKeysChanged(asha.id));
    await devPhone.none(isKeysChanged(asha.id));
  });

  it('signatures are checked: device, fallback key; keys must be 32 bytes of unpadded base64', async () => {
    const other = new Device(asha.id, 'ASHA_PHONE_1');
    const forged = { ...ashaPhone1.body(), signature: other.sign(devicePayload(asha.id, 'ASHA_PHONE_1', ashaPhone1.identityKey, ashaPhone1.signingKey)) };
    let res = await as(asha).put('/e2ee/keys', forged).expect(400);
    expect(res.body.errors).toEqual([{ field: 'signature', message: 'signature does not verify with signingKey' }]);

    // Signed for another account: replaying Bina's upload as Asha fails.
    const binaDevice = new Device(bina.id, 'ASHA_PHONE_1');
    res = await as(asha).put('/e2ee/keys', binaDevice.body()).expect(400);
    expect(res.body.errors[0].field).toBe('signature');

    const badFallback = ashaPhone1.body({ ...ashaPhone1.fallback(), signature: other.sign('x') });
    res = await as(asha).put('/e2ee/keys', badFallback).expect(400);
    expect(res.body.errors[0].field).toBe('fallbackKey.signature');

    // A fallback key signed as a one-time key is not a fallback key.
    const fbId = ashaPhone1.keyId();
    const fbKey = curveKey();
    const asOtk = ashaPhone1.body({ keyId: fbId, key: fbKey, signature: ashaPhone1.sign(oneTimeKeyPayload(asha.id, 'ASHA_PHONE_1', fbId, fbKey)) });
    await as(asha).put('/e2ee/keys', asOtk).expect(400);

    res = await as(asha).put('/e2ee/keys', { ...ashaPhone1.body(), identityKey: `${ashaPhone1.identityKey}=` }).expect(400);
    expect(res.body.errors[0].field).toBe('identityKey');
    res = await as(asha).put('/e2ee/keys', { ...ashaPhone1.body(), signingKey: b64(randomBytes(33)) }).expect(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toContain('signingKey');
    await as(asha).put('/e2ee/keys', { ...ashaPhone1.body(), deviceId: 'has space' }).expect(400);
  });

  // ─── Step 1: one-time keys, claimed once ────────────────────────────────

  it('step 1: Asha uploads 50 one-time keys → count 50; Bina claims Asha → one key; count 49', async () => {
    const keys = ashaPhone1.oneTimeKeys(50);
    expect((await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys }).expect(200)).body).toEqual({ count: 50 });
    expect(await count(asha)).toBe(50);

    const c = await claimOne(bina, asha);
    expect(c.device).toMatchObject({ deviceId: 'ASHA_PHONE_1', identityKey: ashaPhone1.identityKey, signingKey: ashaPhone1.signingKey });
    // One of the 50 (keys uploaded together have no order among them).
    const uploaded = keys.find((k) => k.keyId === c.oneTimeKey!.keyId);
    expect(uploaded).toBeDefined();
    expect(c.oneTimeKey).toMatchObject({ key: uploaded!.key, fallback: false });
    // What Bina's phone checks before trusting them.
    expect(verifySignature(c.device!.signingKey, devicePayload(asha.id, c.device!.deviceId, c.device!.identityKey, c.device!.signingKey), c.device!.signature)).toBe(true);
    expect(verifySignature(c.device!.signingKey, oneTimeKeyPayload(asha.id, c.device!.deviceId, c.oneTimeKey!.keyId, c.oneTimeKey!.key), c.oneTimeKey!.signature)).toBe(true);
    expect(await count(asha)).toBe(49);
  });

  it('one-time key uploads: signatures checked, ids unique, the same key again is ignored, at most 100 a time', async () => {
    const other = new Device(asha.id, 'ASHA_PHONE_1');
    let res = await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: [...ashaPhone1.oneTimeKeys(1), ...other.oneTimeKeys(1)] }).expect(400);
    expect(res.body.errors[0].field).toBe('keys.1.signature');

    // Signed for another device id.
    const k = ashaPhone1.keyId();
    const key = curveKey();
    const wrongDevice = { keyId: k, key, signature: ashaPhone1.sign(oneTimeKeyPayload(asha.id, 'ANOTHER', k, key)) };
    await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: [wrongDevice] }).expect(400);

    const [one] = ashaPhone1.oneTimeKeys(1);
    await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: [one, one] }).expect(400);
    expect((await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: [one] }).expect(200)).body.count).toBe(50);
    expect((await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: [one] }).expect(200)).body.count).toBe(50);

    // Another key under a used id.
    const key2 = curveKey();
    res = await as(asha)
      .post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: [{ keyId: one!.keyId, key: key2, signature: ashaPhone1.sign(oneTimeKeyPayload(asha.id, 'ASHA_PHONE_1', one!.keyId, key2)) }] })
      .expect(409);
    expect(res.body.code).toBe('key_id_taken');

    await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: ashaPhone1.oneTimeKeys(101) }).expect(400);
    // Keys for a device that is not mine now.
    res = await as(asha).post('/e2ee/one-time-keys', { deviceId: 'OLD_PHONE', keys: ashaPhone1.oneTimeKeys(1) }).expect(409);
    expect(res.body.code).toBe('device_mismatch');
    // No device keys yet.
    res = await as(xena).post('/e2ee/one-time-keys', { deviceId: 'X', keys: ashaPhone1.oneTimeKeys(1) }).expect(409);
    expect(res.body.code).toBe('device_mismatch');
    expect(await count(asha)).toBe(50);

    // Undo the extra key so step 2 counts from 49.
    await claimOne(bina, asha);
  });

  // ─── Step 2: the fallback key ───────────────────────────────────────────

  it('step 2: 49 more claims hand out 49 different keys; then the fallback key', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 49; i++) {
      const c = await claimOne(i % 2 ? bina : carl, asha);
      expect(c.oneTimeKey!.fallback).toBe(false);
      seen.add(c.oneTimeKey!.keyId);
    }
    expect(seen.size).toBe(49);
    expect(await count(asha)).toBe(0);

    const f1 = await claimOne(bina, asha);
    const f2 = await claimOne(carl, asha);
    expect(f1.oneTimeKey).toMatchObject({ fallback: true });
    expect(f2.oneTimeKey!.keyId).toBe(f1.oneTimeKey!.keyId);
    expect(verifySignature(ashaPhone1.signingKey, fallbackKeyPayload(asha.id, 'ASHA_PHONE_1', f1.oneTimeKey!.keyId, f1.oneTimeKey!.key), f1.oneTimeKey!.signature)).toBe(true);
  });

  it('claims at the same moment never get the same key', async () => {
    await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: ashaPhone1.oneTimeKeys(20) }).expect(200);
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => claimOne(i % 2 ? bina : carl, asha)));
    expect(new Set(all.map((c) => c.oneTimeKey!.keyId)).size).toBe(20);
    expect(all.every((c) => !c.oneTimeKey!.fallback)).toBe(true);
    expect(await count(asha)).toBe(0);
  });

  it('rotating the fallback key (same device): no event, and claims get the new one', async () => {
    const fb = ashaPhone1.fallback();
    const res = await as(asha).put('/e2ee/keys', ashaPhone1.body(fb)).expect(200);
    expect(res.body.changed).toBe(false);
    await binaPhone.none(isKeysChanged(asha.id));
    expect((await claimOne(bina, asha)).oneTimeKey).toMatchObject({ keyId: fb.keyId, key: fb.key, fallback: true });
  });

  // ─── Step 3: a new phone ────────────────────────────────────────────────

  it('step 3: Asha sets up a new phone → old one-time keys gone, keysChangedAt moves, Bina and Carl hear it', async () => {
    await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: ashaPhone1.oneTimeKeys(5) }).expect(200);
    const before = (await as(bina).get(`/e2ee/keys/${asha.id}`).expect(200)).body;

    const phone2 = new Device(asha.id, 'ASHA_PHONE_2');
    const res = await as(asha).put('/e2ee/keys', phone2.body()).expect(200);
    expect(res.body.changed).toBe(true);
    expect(new Date(res.body.keysChangedAt).getTime()).toBeGreaterThan(new Date(before.device.keysChangedAt).getTime());
    for (const p of [binaPhone, carlPhone]) {
      expect(await p.next(isKeysChanged(asha.id))).toMatchObject({ firstKeys: false, keysChangedAt: res.body.keysChangedAt });
    }
    expect(await count(asha)).toBe(0);

    const after = (await as(bina).get(`/e2ee/keys/${asha.id}`).expect(200)).body;
    expect(after.device).toMatchObject({ deviceId: 'ASHA_PHONE_2', identityKey: phone2.identityKey, keysChangedAt: res.body.keysChangedAt });
    // The old phone can no longer top up.
    expect((await as(asha).post('/e2ee/one-time-keys', { deviceId: 'ASHA_PHONE_1', keys: ashaPhone1.oneTimeKeys(1) }).expect(409)).body.code).toBe('device_mismatch');
    // A claim now gets the new phone's fallback key.
    expect((await claimOne(carl, asha)).device!.deviceId).toBe('ASHA_PHONE_2');
  });

  // ─── Step 4: strangers and blocks ───────────────────────────────────────

  it('step 4: stranger Xena claims Asha → 403; her keys → 404', async () => {
    await claim(xena, asha).expect(403);
    await as(xena).get(`/e2ee/keys/${asha.id}`).expect(404);
  });

  it('a block either way: claim → 403 chat_blocked; keys → 404', async () => {
    expect((await claim(dev, asha).expect(403)).body.code).toBe('chat_blocked');
    await as(dev).put('/e2ee/keys', new Device(dev.id, 'DEV').body()).expect(200);
    expect((await claim(asha, dev).expect(403)).body.code).toBe('chat_blocked');
    await as(dev).get(`/e2ee/keys/${asha.id}`).expect(404);
  });

  it('all or nothing: one person I may not use → 403 and nothing is claimed', async () => {
    const binaDevice = new Device(bina.id, 'BINA');
    await as(bina).put('/e2ee/keys', binaDevice.body()).expect(200);
    await as(bina).post('/e2ee/one-time-keys', { deviceId: 'BINA', keys: binaDevice.oneTimeKeys(3) }).expect(200);
    await claim(carl, bina, xena).expect(403);
    expect(await count(bina)).toBe(3);
  });

  it('several at once, someone with no keys yet, myself, an unknown id', async () => {
    const res = await claim(asha, bina, carl).expect(200);
    const byUser = new Map((res.body.keys as Claimed[]).map((k) => [k.userId, k]));
    expect(byUser.get(bina.id)!.oneTimeKey!.fallback).toBe(false);
    expect(byUser.get(carl.id)).toEqual({ userId: carl.id, device: null, oneTimeKey: null });
    expect(await count(bina)).toBe(2);

    // The same person twice in one call: one key.
    await claim(asha, bina, bina).expect(200);
    expect(await count(bina)).toBe(1);

    expect((await claim(asha, asha).expect(400)).body.errors[0].field).toBe('userIds');
    await as(asha).post('/e2ee/claim', { userIds: [] }).expect(400);
    await as(asha).post('/e2ee/claim', { userIds: ['nope'] }).expect(400);
    await as(asha).post('/e2ee/claim', { userIds: [randomUUID()] }).expect(403);
    expect((await as(carl).get(`/e2ee/keys/${carl.id}`).expect(200)).body).toEqual({ userId: carl.id, device: null });
  });

  it('a shared group is enough; once Carl is removed from it, he may not use Asha\'s keys', async () => {
    await claim(carl, asha).expect(200);
    await as(carl).get(`/e2ee/keys/${asha.id}`).expect(200);
    await as(bina).del(`/chats/${g}/members/${carl.id}`).expect((r) => expect([200, 204]).toContain(r.status));
    await claim(carl, asha).expect(403);
    await as(carl).get(`/e2ee/keys/${asha.id}`).expect(404);
    // ... and he no longer hears about Asha's keys.
    await as(asha).put('/e2ee/keys', new Device(asha.id, 'ASHA_PHONE_3').body()).expect(200);
    await binaPhone.next(isKeysChanged(asha.id));
    await carlPhone.none(isKeysChanged(asha.id));
    expect(ab).toBeTruthy();
  });

  it('RLS: the API role cannot read or write the key tables directly', async () => {
    for (const text of [
      'SELECT * FROM e2ee_devices',
      'SELECT * FROM e2ee_one_time_keys',
      `DELETE FROM e2ee_one_time_keys`,
    ]) {
      await expect(harness.appPool.query(text)).rejects.toThrow(/permission denied/);
    }
  });
});
