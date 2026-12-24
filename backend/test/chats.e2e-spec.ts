import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { WebSocket } from 'ws';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { CHAT_WS_PATH, ChatGateway } from '../src/chats/chat.gateway.js';
import { StorageService } from '../src/storage/storage.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Chats (Backend-36 REST, Backend-37 WebSocket, Backend-38 media and push).
 *
 *   Asha ── shares a vault ── Ravi        (family: may chat)
 *   Asha ── shares a vault ── Meena       (family: may be added to a group)
 *   Stranger                              (shares nothing: may not be found by id)
 */

class FakeStorage {
  readonly objects = new Map<string, { bytes: number; contentType: string }>();
  get configured() {
    return true;
  }
  key(p: { vaultId: string; memoryId: string; assetId: string; variant?: string }) {
    return `vault/${p.vaultId}/memory/${p.memoryId}/asset/${p.assetId}/${p.variant ?? 'original'}`;
  }
  avatarKey(p: { vaultId: string; userId: string; assetId: string; variant?: string }) {
    return `vault/${p.vaultId}/avatar/${p.userId}/asset/${p.assetId}/${p.variant ?? 'original'}`;
  }
  chatKey(p: { vaultId: string; chatId: string; assetId: string; variant?: string }) {
    return `vault/${p.vaultId}/chat/${p.chatId}/asset/${p.assetId}/${p.variant ?? 'original'}`;
  }
  assetIdFromKey(key: string) {
    const parts = key.split('/');
    return parts[4] === 'asset' && parts[5] ? parts[5] : null;
  }
  async presignUpload(key: string) {
    return { url: `https://fake.r2/${key}?signature=x`, expiresInSeconds: 86_400 };
  }
  async presignDownload(key: string) {
    return { url: `https://fake.r2/${key}?download=1`, expiresInSeconds: 300 };
  }
  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { bytes: o.bytes, etag: 'abc123', contentType: o.contentType } : null;
  }
  async remove(key: string) {
    this.objects.delete(key);
  }
}

type User = { token: string; id: string };
type Frame = Record<string, unknown> & { type: string };

/** A socket that keeps every frame, so a test can wait for the one it wants. */
class Phone {
  readonly frames: Frame[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => this.frames.push(JSON.parse(data.toString()) as Frame));
  }

  static open(base: string, token: string | null, viaQuery = false): Promise<Phone> {
    const url = `${base}${CHAT_WS_PATH}${token && viaQuery ? `?access_token=${token}` : ''}`;
    const ws = new WebSocket(url, {
      headers: token && !viaQuery ? { Authorization: `Bearer ${token}` } : {},
    });
    const phone = new Phone(ws);
    return new Promise((resolve, reject) => {
      ws.once('open', () => resolve(phone));
      ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.once('error', reject);
    });
  }

  send(frame: Frame) {
    this.ws.send(JSON.stringify(frame));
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

  /** Nothing matching arrives within `ms`. */
  async silent(match: (f: Frame) => boolean, ms = 400) {
    await new Promise((r) => setTimeout(r, ms));
    expect(this.frames.filter(match)).toEqual([]);
  }

  close() {
    this.ws.close();
  }
}

describe('Chats', () => {
  let app: INestApplication;
  let harness: Harness;
  let base: string;
  const storage = new FakeStorage();

  const CODE = '424242';
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const http = () => request(app.getHttpServer());
  const as = (u: User) => ({
    get: (p: string) => http().get(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
    post: (p: string, body: object = {}) =>
      http().post(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    patch: (p: string, body: object) =>
      http().patch(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });
  const text = (u: User, chatId: string, body: string, extra: object = {}) =>
    as(u).post(`/chats/${chatId}/messages`, { clientId: randomUUID(), kind: 'text', body, ...extra });

  let asha: User, ravi: User, meena: User, stranger: User;
  const phones: Phone[] = [];
  const phone = async (u: User, viaQuery = false) => {
    const p = await Phone.open(base, u.token, viaQuery);
    phones.push(p);
    await p.next((f) => f.type === 'hello');
    return p;
  };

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

  async function family(owner: User, ...others: User[]) {
    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, 'Family') RETURNING id`,
      [owner.id],
    );
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0].id, owner.id]);
    for (const o of others) {
      await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'contributor')`, [rows[0].id, o.id]);
    }
    return rows[0].id as string;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    delete process.env.REDIS_URL; // one instance: events stay in-process
    harness = await connect();
    await resetDatabase(harness.ownerPool);

    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();
    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    base = `ws://127.0.0.1:${port}`;

    asha = await signUp('asha@example.com', 'Asha');
    ravi = await signUp('ravi@example.com', 'Ravi');
    meena = await signUp('meena@example.com', 'Meena');
    stranger = await signUp('stranger@example.com', 'Stranger');
    await family(asha, ravi, meena);
    await family(stranger);
  }, 90_000);

  afterEach(() => {
    while (phones.length) phones.pop()!.close();
  });

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── Backend-36: REST ───────────────────────────────────────────────────

  let direct: string;

  it('opens a direct chat with family, once; strangers need a request (403)', async () => {
    const first = await as(asha).post('/chats/direct', { userId: ravi.id }).expect(200);
    expect(first.body.created).toBe(true);
    expect(first.body.chat).toMatchObject({ kind: 'direct', title: 'Ravi', otherUserId: ravi.id });
    direct = first.body.chat.id;

    const again = await as(ravi).post('/chats/direct', { userId: asha.id }).expect(200);
    expect(again.body).toMatchObject({ created: false, chat: { id: direct, title: 'Asha' } });

    // D-19: a live account that is not family or connected needs a request first.
    await as(asha).post('/chats/direct', { userId: stranger.id }).expect(403);
    await as(asha).post('/chats/direct', { userId: asha.id }).expect(404);
    await as(asha).post('/chats/direct', { email: 'nobody@example.com' }).expect(404);
    await as(asha).post('/chats/direct', { userId: ravi.id, email: 'x@y.co' }).expect(400);
  });

  it('sends, retries idempotently, and lists with unread counts and ticks', async () => {
    const clientId = randomUUID();
    const sent = await as(asha)
      .post(`/chats/${direct}/messages`, { clientId, kind: 'text', body: 'Dinner at 8?' })
      .expect(201);
    expect(sent.body).toMatchObject({ kind: 'text', text: 'Dinner at 8?', mine: true, status: 'sent', clientId });
    const retry = await as(asha)
      .post(`/chats/${direct}/messages`, { clientId, kind: 'text', body: 'Dinner at 8?' })
      .expect(201);
    expect(retry.body.id).toBe(sent.body.id);

    const list = await as(ravi).get('/chats').expect(200);
    expect(list.body.items[0]).toMatchObject({
      id: direct,
      unreadCount: 1,
      lastMessage: { preview: 'Dinner at 8?', mine: false, senderName: 'Asha' },
    });
    // Ticks on the list row are for my own last message only.
    expect(list.body.items[0].lastMessage.status ?? null).toBeNull();
    const ticksOf = async () => {
      const rows = (await as(asha).get('/chats').expect(200)).body.items;
      const one = (await as(asha).get(`/chats/${direct}`).expect(200)).body;
      expect(one.lastMessage.status).toBe(rows.find((c: { id: string }) => c.id === direct).lastMessage.status);
      return one.lastMessage.status;
    };
    expect(await ticksOf()).toBe('sent');
    await as(ravi).post(`/chats/${direct}/delivered`, { upToMessageId: sent.body.id }).expect(200);
    expect(await ticksOf()).toBe('delivered');

    await as(ravi).post(`/chats/${direct}/read`, { upToMessageId: sent.body.id }).expect(200);
    expect(await ticksOf()).toBe('read');
    const history = await as(asha).get(`/chats/${direct}/messages`).expect(200);
    expect(history.body.items[0]).toMatchObject({ id: sent.body.id, status: 'read' });
    const { rows } = await q(`SELECT count(*)::int AS n FROM scheduled_jobs WHERE kind = 'chat_push'`);
    expect(rows[0].n).toBe(1); // the retry queued no second push
  });

  it('keeps outsiders out of a chat entirely', async () => {
    await as(stranger).get(`/chats/${direct}`).expect(404);
    await as(stranger).get(`/chats/${direct}/messages`).expect(404);
    await text(stranger, direct, 'hi').expect(404);
  });

  let group: string;

  it('runs a group: create, add, history window, leave, admin hand-over', async () => {
    const created = await as(asha).post('/chats/groups', { title: 'Cousins', memberIds: [ravi.id] }).expect(201);
    group = created.body.id;
    expect(created.body).toMatchObject({ kind: 'group', title: 'Cousins', role: 'admin' });
    await text(asha, group, 'before Meena').expect(201);

    await as(ravi).post(`/chats/${group}/members`, { userIds: [meena.id] }).expect(403);
    await as(asha).post(`/chats/${group}/members`, { userIds: [meena.id] }).expect(200);
    // D-19: not family, so invited rather than added.
    const invited = await as(asha).post(`/chats/${group}/members`, { userIds: [stranger.id] }).expect(200);
    expect(invited.body).toMatchObject({ added: 0, addedIds: [], invitedIds: [stranger.id] });
    // An id with no account is still a 400.
    await as(asha).post(`/chats/${group}/members`, { userIds: ['01900000-0000-7000-8000-0000000000ff'] }).expect(400);

    const seen = await as(meena).get(`/chats/${group}/messages`).expect(200);
    const texts = seen.body.items.map((m: { text: string }) => m.text);
    expect(texts).not.toContain('before Meena');
    expect(texts).toContain('Asha added you');

    await as(asha).del(`/chats/${group}/members/${asha.id}`).expect(204);
    const after = await as(ravi).get(`/chats/${group}`).expect(200);
    const roles = Object.fromEntries(after.body.members.map((m: { id: string; role: string }) => [m.id, m.role]));
    expect(roles[ravi.id]).toBe('admin');
    expect(roles[asha.id]).toBeUndefined();
    await text(asha, group, 'still here?').expect(403);
    const old = await as(asha).get(`/chats/${group}`).expect(200);
    expect(old.body.left).toBe(true);
  });

  it('deletes for me, and for everyone within the hour', async () => {
    const m = await text(ravi, direct, 'oops').expect(201);
    await as(asha).del(`/messages/${m.body.id}?for=everyone`).expect(404);
    await as(ravi).del(`/messages/${m.body.id}?for=everyone`).expect(204);
    const seen = await as(asha).get(`/chats/${direct}/messages`).expect(200);
    expect(seen.body.items.find((x: { id: string }) => x.id === m.body.id)).toMatchObject({
      deleted: true,
      text: null,
    });

    const old = await text(ravi, direct, 'old').expect(201);
    // Both joined seconds ago: move the join back too, or the old message falls outside their window.
    await q(`UPDATE conversation_members SET joined_at = now() - interval '3 hours' WHERE conversation_id = $1`, [
      direct,
    ]);
    await q(`UPDATE messages SET created_at = now() - interval '2 hours' WHERE id = $1`, [old.body.id]);
    await as(ravi).del(`/messages/${old.body.id}?for=everyone`).expect(409);

    await as(asha).del(`/messages/${old.body.id}?for=me`).expect(204);
    const mine = await as(asha).get(`/chats/${direct}/messages`).expect(200);
    expect(mine.body.items.map((x: { id: string }) => x.id)).not.toContain(old.body.id);
  });

  // ─── Backend-38: media ──────────────────────────────────────────────────

  it('sends a photo uploaded for the chat; only the chat can read it', async () => {
    const start = await as(asha)
      .post('/uploads', {
        purpose: 'chat',
        chatId: direct,
        filename: 'goa.jpg',
        contentType: 'image/jpeg',
        bytes: 2048,
        kind: 'image',
        clientId: randomUUID(),
      })
      .expect(201);
    storage.objects.set(start.body.storageKey, { bytes: 2048, contentType: 'image/jpeg' });
    const done = await as(asha)
      .post(`/uploads/${start.body.uploadId}/complete`, { kind: 'image', contentType: 'image/jpeg', width: 800, height: 600 })
      .expect(200);

    await as(stranger)
      .post('/uploads', {
        purpose: 'chat', chatId: direct, filename: 'x.jpg', contentType: 'image/jpeg',
        bytes: 10, kind: 'image', clientId: randomUUID(),
      })
      .expect(404);

    // Not yet in a message: Ravi cannot see it, and it cannot go to another chat.
    await as(ravi).get(`/media/${done.body.assetId}/url`).expect(404);
    await as(asha)
      .post(`/chats/${group}/messages`, { clientId: randomUUID(), kind: 'photo', mediaId: done.body.assetId })
      .expect((r) => expect([400, 403, 422]).toContain(r.status));

    const sent = await as(asha)
      .post(`/chats/${direct}/messages`, { clientId: randomUUID(), kind: 'photo', mediaId: done.body.assetId, body: 'Goa!' })
      .expect(201);
    expect(sent.body.media).toMatchObject({ width: 800, height: 600 });
    await as(ravi).get(`/media/${done.body.assetId}/url`).expect(200);
    await as(stranger).get(`/media/${done.body.assetId}/url`).expect(404);

    const hub = await as(asha).get('/media').expect(200);
    expect(hub.body.items.map((i: { id: string }) => i.id)).not.toContain(done.body.assetId);
  });

  // ─── Backend-37: WebSocket ──────────────────────────────────────────────

  it('refuses a socket without a valid access token', async () => {
    await expect(Phone.open(base, null)).rejects.toThrow('HTTP 401');
    await expect(Phone.open(base, 'not-a-token')).rejects.toThrow('HTTP 401');
  });

  it('delivers a new message to the other member, and the receipt back', async () => {
    const ashaPhone = await phone(asha);
    const raviPhone = await phone(ravi, true); // token in the query string

    const sent = await text(asha, direct, 'are you there?').expect(201);
    const arrived = await raviPhone.next((f) => f.type === 'message.new');
    expect(arrived).toMatchObject({ chatId: direct, senderId: asha.id, message: { id: sent.body.id, text: 'are you there?' } });
    expect(arrived).not.toHaveProperty('userIds');
    await ashaPhone.next((f) => f.type === 'message.new'); // her other devices stay in step

    raviPhone.send({ type: 'delivered', chatId: direct, upToMessageId: sent.body.id });
    await ashaPhone.next((f) => f.type === 'receipt' && f.receipt === 'delivered' && f.userId === ravi.id);
    raviPhone.send({ type: 'read', chatId: direct, upToMessageId: sent.body.id });
    await ashaPhone.next((f) => f.type === 'receipt' && f.receipt === 'read');

    const ticks = await as(asha).get(`/chats/${direct}/messages?limit=1`).expect(200);
    expect(ticks.body.items[0].status).toBe('read');
  });

  it('relays typing to the others only, and never to outsiders', async () => {
    const ashaPhone = await phone(asha);
    const raviPhone = await phone(ravi);
    const strangerPhone = await phone(stranger);

    ashaPhone.send({ type: 'typing', chatId: direct });
    expect(await raviPhone.next((f) => f.type === 'typing')).toMatchObject({
      chatId: direct, userId: asha.id, expiresInMs: 5000,
    });
    await ashaPhone.silent((f) => f.type === 'typing');
    await strangerPhone.silent((f) => f.type === 'typing');

    strangerPhone.send({ type: 'typing', chatId: direct });
    expect(await strangerPhone.next((f) => f.type === 'error')).toMatchObject({ code: 'not_found', for: 'typing' });
    await raviPhone.silent((f) => f.type === 'typing' && f.userId === stranger.id);
  });

  it('answers ping, and rejects frames it does not understand', async () => {
    const p = await phone(asha);
    p.send({ type: 'ping' });
    await p.next((f) => f.type === 'pong');
    p.send({ type: 'send', chatId: direct });
    expect(await p.next((f) => f.type === 'error')).toMatchObject({ code: 'bad_frame' });
  });

  it('shows who is online, tells chat partners, and stamps last seen on leaving', async () => {
    const ashaPhone = await phone(asha);
    const raviPhone = await phone(ravi);
    await ashaPhone.next((f) => f.type === 'presence' && f.userId === ravi.id && f.online === true);

    const chat = await as(asha).get(`/chats/${direct}`).expect(200);
    const online = Object.fromEntries(chat.body.members.map((m: { id: string; online: boolean }) => [m.id, m.online]));
    expect(online[ravi.id]).toBe(true);

    raviPhone.close();
    const gone = await ashaPhone.next((f) => f.type === 'presence' && f.userId === ravi.id && f.online === false);
    expect(typeof gone.lastSeenAt).toBe('string');
    const later = await as(asha).get(`/chats/${direct}`).expect(200);
    const r = later.body.members.find((m: { id: string }) => m.id === ravi.id);
    expect(r).toMatchObject({ online: false, lastSeenAt: gone.lastSeenAt });
  });

  it('closes a socket with 4401 when its session is revoked', async () => {
    const extra = await signUp('ravi@example.com', 'Ravi');
    const p = await phone(extra);
    await q(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [extra.id]);
    const closed = new Promise<number>((resolve) => p.ws.once('close', (c) => resolve(c)));
    // The minute timer, run now (last test: it also ends Ravi's other sessions).
    await (app.get(ChatGateway) as unknown as { revalidate: () => Promise<void> }).revalidate();
    expect(await closed).toBe(4401);
  });
});
