import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { WebSocket } from 'ws';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { CHAT_WS_PATH } from '../src/chats/chat.gateway.js';
import { StorageService } from '../src/storage/storage.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-44: richer reply quotes, reply privately, delete many, clear chat, delete chat.
 *
 *   Asha, Bina, Carl share the "Family" vault (anyone may chat with anyone).
 *   Dev shares a vault with Asha only: Bina may not chat with Dev directly.
 *   Group G (Asha, Bina, Carl); group H (Asha, Bina, Dev).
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
  /** The file name shows in the URL, as the real store's Content-Disposition would. */
  async presignDownload(key: string, _ttl?: number, fileName?: string) {
    const name = fileName ? `&name=${encodeURIComponent(fileName)}` : '';
    return { url: `https://fake.r2/${key}?download=1${name}`, expiresInSeconds: 300 };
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
  close() {
    this.ws.close();
  }
}


describe('Reply, delete many, clear and delete chat (Backend-44)', () => {
  let app: INestApplication;
  let harness: Harness;
  let base: string;
  const storage = new FakeStorage();
  const phones: Phone[] = [];

  const CODE = '424242';
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const http = () => request(app.getHttpServer());
  const as = (u: User) => ({
    get: (p: string) => http().get(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
    post: (p: string, body: object = {}) =>
      http().post(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });

  let asha: User, bina: User, carl: User, dev: User;
  let ab: string; // Asha–Bina direct
  let bc: string; // Bina–Carl direct
  let groupG: string; // Asha, Bina, Carl
  let groupH: string; // Asha, Bina, Dev
  const sent: Record<string, string> = {};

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

  const send = (u: User, chatId: string, body: object) =>
    as(u).post(`/chats/${chatId}/messages`, { clientId: randomUUID(), ...body });

  async function text(u: User, chatId: string, body: string, extra: object = {}) {
    const res = await send(u, chatId, { kind: 'text', body, ...extra }).expect(201);
    return res.body.id as string;
  }

  async function upload(u: User, chatId: string, filename: string, contentType: string, kind: string) {
    const start = await as(u)
      .post('/uploads', { purpose: 'chat', chatId, filename, contentType, bytes: 2048, kind, clientId: randomUUID() })
      .expect(201);
    storage.objects.set(start.body.storageKey, { bytes: 2048, contentType });
    const done = await as(u).post(`/uploads/${start.body.uploadId}/complete`, { kind, contentType }).expect(200);
    return done.body.assetId as string;
  }

  async function messages(u: User, chatId: string, query = 'limit=100') {
    return (await as(u).get(`/chats/${chatId}/messages?${query}`).expect(200)).body.items as {
      id: string; text: string | null; deleted: boolean; deletedByMe: boolean; replyTo: Record<string, unknown> | null;
    }[];
  }
  const one = async (u: User, chatId: string, id: string) => {
    const m = (await messages(u, chatId)).find((x) => x.id === id);
    expect(m).toBeDefined();
    return m!;
  };
  const chatList = async (u: User) =>
    (await as(u).get('/chats?limit=100').expect(200)).body.items as {
      id: string; unreadCount: number; lastMessage: { preview: string } | null;
    }[];

  const phone = async (u: User) => {
    const p = await Phone.open(base, u.token);
    phones.push(p);
    await p.next((f) => f.type === 'hello');
    return p;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    delete process.env.REDIS_URL;
    harness = await connect();
    await resetDatabase(harness.ownerPool);

    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();
    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.listen(0, '127.0.0.1');
    base = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    carl = await signUp('carl@example.com', 'Carl');
    dev = await signUp('dev@example.com', 'Dev');
    await vault(asha, bina, carl);
    await vault(asha, dev);

    ab = (await as(asha).post('/chats/direct', { userId: bina.id }).expect(200)).body.chat.id;
    bc = (await as(bina).post('/chats/direct', { userId: carl.id }).expect(200)).body.chat.id;
    groupG = (await as(asha).post('/chats/groups', { title: 'G', memberIds: [bina.id, carl.id] }).expect(201)).body.id;
    groupH = (await as(asha).post('/chats/groups', { title: 'H', memberIds: [bina.id, dev.id] }).expect(201)).body.id;
  }, 90_000);

  afterAll(async () => {
    for (const p of phones) p.close();
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── Reply quotes ───────────────────────────────────────────────────────

  it('step 1: a reply to a photo quotes kind, sender, caption and thumbnail', async () => {
    const assetId = await upload(asha, ab, 'goa.jpg', 'image/jpeg', 'image');
    sent.photo = (await send(asha, ab, { kind: 'photo', mediaId: assetId, body: 'Goa!' }).expect(201)).body.id;
    const reply = await send(bina, ab, { kind: 'text', body: 'Lovely', replyToId: sent.photo }).expect(201);
    sent.replyToPhoto = reply.body.id;
    expect(reply.body.replyTo).toMatchObject({
      id: sent.photo, chatId: null, senderId: asha.id, senderName: 'Asha', kind: 'photo', text: 'Goa!',
      fileName: null, deleted: false, preview: '📷 Goa!',
    });
    expect(reply.body.replyTo.thumbnailUrl).toContain(assetId);

    const forAsha = await one(asha, ab, sent.replyToPhoto);
    expect(forAsha.replyTo).toMatchObject({ senderName: 'You', kind: 'photo' });
  });

  it('quotes the first 200 characters of a text, and a document by its file name', async () => {
    const long = 'x'.repeat(250);
    const t = await text(asha, ab, long);
    const r1 = await send(bina, ab, { kind: 'text', body: 'ok', replyToId: t }).expect(201);
    expect(r1.body.replyTo.text).toBe('x'.repeat(200));
    expect(r1.body.replyTo.thumbnailUrl).toBeNull();

    const doc = await upload(asha, ab, 'Report.pdf', 'application/pdf', 'document');
    const d = (await send(asha, ab, { kind: 'document', mediaId: doc }).expect(201)).body.id;
    const r2 = await send(bina, ab, { kind: 'text', body: 'reading', replyToId: d }).expect(201);
    expect(r2.body.replyTo).toMatchObject({ kind: 'document', fileName: 'Report.pdf', text: null, thumbnailUrl: null });

    const loc = (await send(asha, ab, { kind: 'location', location: { lat: 1, lng: 2 } }).expect(201)).body.id;
    const r3 = await send(bina, ab, { kind: 'text', body: 'coming', replyToId: loc }).expect(201);
    expect(r3.body.replyTo).toMatchObject({ kind: 'location', preview: '📍 Location' });
  });

  it('step 2: Asha deletes the photo for everyone → the quote says deleted and shows nothing; deletedByMe for Asha', async () => {
    await as(asha).del(`/messages/${sent.photo}?for=everyone`).expect(204);
    const reply = await one(bina, ab, sent.replyToPhoto);
    expect(reply.replyTo).toMatchObject({ id: sent.photo, deleted: true, text: null, thumbnailUrl: null });

    expect(await one(asha, ab, sent.photo)).toMatchObject({ deleted: true, deletedByMe: true });
    expect(await one(bina, ab, sent.photo)).toMatchObject({ deleted: true, deletedByMe: false });
  });

  // ─── Reply privately ────────────────────────────────────────────────────

  it("step 3: Bina replies privately to Carl's group message; Carl sees the quote in their direct chat", async () => {
    sent.cake = await text(carl, groupG, "Who's bringing the cake?");
    const res = await send(bina, bc, { kind: 'text', body: 'I will!', replyToId: sent.cake, replyToChatId: groupG }).expect(201);
    sent.privateReply = res.body.id;
    expect(res.body.replyTo).toMatchObject({
      id: sent.cake, chatId: groupG, senderId: carl.id, senderName: 'Carl', kind: 'text',
      text: "Who's bringing the cake?", deleted: false,
    });
    const forCarl = await one(carl, bc, sent.privateReply);
    expect(forCarl.replyTo).toMatchObject({ id: sent.cake, chatId: groupG, senderName: 'You', text: "Who's bringing the cake?" });
  });

  it('the private quote is a copy: it survives Carl clearing the group; deleting the original marks it deleted', async () => {
    // Carl clears the group: the quote in the direct chat is a copy, so it stays.
    const snacks = await text(carl, groupG, 'Snacks?');
    const reply = (await send(bina, bc, { kind: 'text', body: 'Chips', replyToId: snacks, replyToChatId: groupG }).expect(201)).body.id;
    await as(carl).post(`/chats/${groupG}/clear`).expect(204);
    expect((await one(carl, bc, reply)).replyTo).toMatchObject({ text: 'Snacks?', deleted: false });
    // A cleared message is gone for Carl: he can no longer delete it for everyone.
    await as(carl).del(`/messages/${snacks}?for=everyone`).expect(404);

    // Deleting the original for everyone marks the copy deleted.
    const cake = await text(carl, groupG, 'Cake at 6');
    const r2 = (await send(bina, bc, { kind: 'text', body: 'Yum', replyToId: cake, replyToChatId: groupG }).expect(201)).body.id;
    await as(carl).del(`/messages/${cake}?for=everyone`).expect(204);
    expect((await one(bina, bc, r2)).replyTo).toMatchObject({ deleted: true, text: null, chatId: groupG });
  });

  it('reply privately: 404 when Bina cannot see the message, 403 when Bina may not chat with its sender', async () => {
    const other = (await as(asha).post('/chats/groups', { title: 'Not Bina', memberIds: [carl.id] }).expect(201)).body.id;
    const hidden = await text(carl, other, 'secret');
    await send(bina, bc, { kind: 'text', body: 'x', replyToId: hidden, replyToChatId: other }).expect(404);
    await send(bina, bc, { kind: 'text', body: 'x', replyToId: randomUUID(), replyToChatId: groupG }).expect(404);

    // Dev shares only group H with Bina: no family, no connection, no direct chat.
    const devsMessage = await text(dev, groupH, 'Hello all');
    const refused = await send(bina, bc, { kind: 'text', body: 'x', replyToId: devsMessage, replyToChatId: groupH }).expect(403);
    expect(refused.body).toMatchObject({ code: 'cannot_reach' });
  });

  it('reply privately: only in the direct chat with the sender, not to my own message, and needs replyToId', async () => {
    const carls = await text(carl, groupG, 'Party at 7');
    const wrong = await send(bina, ab, { kind: 'text', body: 'x', replyToId: carls, replyToChatId: groupG }).expect(422);
    expect(wrong.body.errors[0].field).toBe('replyToChatId');

    const mine = await text(bina, groupG, 'Me too');
    await send(bina, bc, { kind: 'text', body: 'x', replyToId: mine, replyToChatId: groupG }).expect(422);
    await send(bina, bc, { kind: 'text', body: 'x', replyToChatId: groupG }).expect(422);
  });

  it('a group member who left cannot reply privately from it (404)', async () => {
    const left = (await as(asha).post('/chats/groups', { title: 'Brief', memberIds: [bina.id, carl.id] }).expect(201)).body.id;
    const m = await text(carl, left, 'Hi');
    await as(bina).del(`/chats/${left}/members/${bina.id}`).expect((r) => expect([200, 204]).toContain(r.status));
    await send(bina, bc, { kind: 'text', body: 'x', replyToId: m, replyToChatId: left }).expect(404);
  });

  // ─── Delete many ────────────────────────────────────────────────────────

  it("step 4: 3 of mine and 1 of Bina's for everyone → 409 with the list, nothing deleted", async () => {
    const mine = [await text(asha, ab, 'one'), await text(asha, ab, 'two'), await text(asha, ab, 'three')];
    const hers = await text(bina, ab, 'four');
    sent.mine = mine.join(',');

    const res = await as(asha).post('/messages/delete', { ids: [...mine, hers], for: 'everyone' }).expect(409);
    expect(res.body).toMatchObject({ code: 'not_deletable_for_everyone', deleted: [] });
    expect(res.body.failed).toEqual([{ id: hers, reason: 'not_mine' }]);
    for (const id of mine) expect((await one(bina, ab, id)).deleted).toBe(false);
  });

  it('step 4: only my 3 → 200, and Bina gets ONE message.deleted event with the 3 ids', async () => {
    const b = await phone(bina);
    const mine = sent.mine!.split(',');
    const res = await as(asha).post('/messages/delete', { ids: mine, for: 'everyone' }).expect(200);
    expect(res.body).toEqual({ deleted: mine, failed: [] });

    const frame = await b.next((f) => f.type === 'message.deleted');
    expect(frame).toMatchObject({ chatId: ab, messageIds: mine, messageId: mine[0] });
    await new Promise((r) => setTimeout(r, 300));
    expect(b.frames.filter((f) => f.type === 'message.deleted')).toEqual([]);
    for (const id of mine) expect(await one(bina, ab, id)).toMatchObject({ deleted: true, text: null });

    // Again: already deleted counts as deleted.
    await as(asha).post('/messages/delete', { ids: mine, for: 'everyone' }).expect(200);
  });

  it('past the window or unknown → 409 with window_passed / not_found; files go with the messages', async () => {
    const old = await text(asha, ab, 'old one');
    // Asha and Bina have been in this chat for a day; this one was sent 2 hours ago.
    await q(`UPDATE conversation_members SET joined_at = now() - interval '1 day' WHERE conversation_id = $1`, [ab]);
    await q(`UPDATE messages SET created_at = now() - interval '2 hours' WHERE id = $1`, [old]);
    const fresh = await text(asha, ab, 'fresh');
    const ghost = randomUUID();
    const res = await as(asha).post('/messages/delete', { ids: [fresh, old, ghost], for: 'everyone' }).expect(409);
    expect(res.body.failed).toEqual(
      expect.arrayContaining([{ id: old, reason: 'window_passed' }, { id: ghost, reason: 'not_found' }]),
    );
    expect(res.body.failed).toHaveLength(2);
    expect((await one(bina, ab, fresh)).deleted).toBe(false);

    const assetId = await upload(asha, ab, 'p.jpg', 'image/jpeg', 'image');
    const photo = (await send(asha, ab, { kind: 'photo', mediaId: assetId }).expect(201)).body.id;
    await as(bina).get(`/media/${assetId}/url`).expect(200);
    await as(asha).post('/messages/delete', { ids: [photo, fresh], for: 'everyone' }).expect(200);
    await as(bina).get(`/media/${assetId}/url`).expect(404);
  });

  it('100 at once in one call; 101 or none is 400', async () => {
    // Asha and Carl's own chat, joined long ago, with 100 recent messages.
    const ac = (await as(asha).post('/chats/direct', { userId: carl.id }).expect(200)).body.chat.id;
    await q(`UPDATE conversation_members SET joined_at = now() - interval '1 day' WHERE conversation_id = $1`, [ac]);
    const { rows } = await q(
      `INSERT INTO messages (id, conversation_id, sender_id, kind, body, created_at)
       SELECT uuid_generate_v7(), $1, $2, 'text', 'bulk ' || g, now() - interval '1 minute'
         FROM generate_series(1, 100) g
       RETURNING id`,
      [ac, asha.id],
    );
    const ids = rows.map((r: { id: string }) => r.id);
    const res = await as(asha).post('/messages/delete', { ids, for: 'everyone' }).expect(200);
    expect(res.body.deleted).toHaveLength(100);
    const left = await q(`SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1 AND NOT deleted_for_everyone`, [ac]);
    expect(left.rows[0].n).toBe(0);

    const tooMany = await as(asha).post('/messages/delete', { ids: [...ids, randomUUID()], for: 'everyone' }).expect(400);
    expect(tooMany.body.errors[0].field).toBe('ids');
    await as(asha).post('/messages/delete', { ids: [], for: 'me' }).expect(400);
    await as(asha).post('/messages/delete', { ids: [randomUUID()], for: 'all' }).expect(400);
    await as(asha).post('/messages/delete', { ids: ['nope'], for: 'me' }).expect(400);
  });

  it('for me: what I can read is hidden for me only; the rest is not_found', async () => {
    const a = await text(bina, ab, 'hide me');
    const b = await text(asha, ab, 'and me');
    const ghost = randomUUID();
    const res = await as(asha).post('/messages/delete', { ids: [a, b, ghost], for: 'me' }).expect(200);
    expect(res.body).toEqual({ deleted: [a, b], failed: [{ id: ghost, reason: 'not_found' }] });
    const mine = (await messages(asha, ab)).map((m) => m.id);
    expect(mine).not.toContain(a);
    expect(mine).not.toContain(b);
    const hers = (await messages(bina, ab)).map((m) => m.id);
    expect(hers).toEqual(expect.arrayContaining([a, b]));
  });

  // ─── Clear chat ─────────────────────────────────────────────────────────

  it("step 5: Asha clears the chat → her messages, unread, search, media and paging are empty; Bina's view is unchanged", async () => {
    const bBefore = (await messages(bina, ab)).length;
    await text(bina, ab, 'unread searchable alpha');
    await text(bina, ab, 'unread two');
    expect((await chatList(asha)).find((c) => c.id === ab)!.unreadCount).toBeGreaterThanOrEqual(2);

    const a = await phone(asha);
    await as(asha).post(`/chats/${ab}/clear`).expect(204);
    const frame = await a.next((f) => f.type === 'chat.cleared');
    expect(frame).toMatchObject({ chatId: ab, deleted: false });
    expect(typeof frame.clearedAt).toBe('string');

    expect(await messages(asha, ab)).toEqual([]);
    const row = (await chatList(asha)).find((c) => c.id === ab)!;
    expect(row).toMatchObject({ unreadCount: 0, lastMessage: null });
    expect((await as(asha).get(`/chats/${ab}/messages/search?q=alpha`).expect(200)).body.items).toEqual([]);
    expect((await as(asha).get(`/chats/${ab}/media?type=docs`).expect(200)).body.items).toEqual([]);
    expect((await as(asha).get(`/chats/${ab}/media?type=media`).expect(200)).body.items).toEqual([]);
    expect((await as(asha).get(`/chats/${ab}/info`).expect(200)).body.counts).toEqual({ media: 0, links: 0, docs: 0 });

    // Bina still has everything, plus the two new ones.
    expect((await messages(bina, ab)).length).toBe(bBefore + 2);
    expect((await as(bina).get(`/chats/${ab}/messages/search?q=alpha`).expect(200)).body.items).toHaveLength(1);
  });

  it('after clearing, only newer messages arrive; paging never brings the old ones back', async () => {
    const hi = await text(bina, ab, 'after clear');
    const items = await messages(asha, ab);
    expect(items.map((m) => m.text)).toEqual(['after clear']);
    expect(await messages(asha, ab, `before=${hi}&limit=50`)).toEqual([]);
    expect((await chatList(asha)).find((c) => c.id === ab)!.unreadCount).toBe(1);
  });

  it('clear: someone never in the chat gets 404', async () => {
    await as(dev).post(`/chats/${ab}/clear`).expect(404);
    await as(dev).post(`/chats/${randomUUID()}/clear`).expect(404);
  });

  // ─── Delete chat ────────────────────────────────────────────────────────

  it('step 6: Asha deletes the direct chat → gone from her list; Bina says "Hi" → back with only "Hi"', async () => {
    await as(asha).del(`/chats/${ab}?for=me`).expect(204);
    expect((await chatList(asha)).map((c) => c.id)).not.toContain(ab);
    expect((await chatList(bina)).map((c) => c.id)).toContain(ab);
    expect((await messages(bina, ab)).length).toBeGreaterThan(1);

    await text(bina, ab, 'Hi');
    const row = (await chatList(asha)).find((c) => c.id === ab);
    expect(row).toMatchObject({ unreadCount: 1, lastMessage: { preview: 'Hi' } });
    expect((await messages(asha, ab)).map((m) => m.text)).toEqual(['Hi']);
  });

  it('a group: 409 must_leave_first; after leaving it is deleted and stays gone as the group goes on', async () => {
    const res = await as(carl).del(`/chats/${groupG}?for=me`).expect(409);
    expect(res.body).toMatchObject({ code: 'must_leave_first' });

    await as(carl).del(`/chats/${groupG}/members/${carl.id}`).expect((r) => expect([200, 204]).toContain(r.status));
    expect((await chatList(carl)).map((c) => c.id)).toContain(groupG);
    await as(carl).del(`/chats/${groupG}`).expect(204);
    expect((await chatList(carl)).map((c) => c.id)).not.toContain(groupG);

    await text(asha, groupG, 'still here');
    expect((await chatList(carl)).map((c) => c.id)).not.toContain(groupG);
    expect(await messages(carl, groupG)).toEqual([]);
  });

  it('delete chat: only for=me; 404 for a stranger', async () => {
    await as(asha).del(`/chats/${ab}?for=everyone`).expect(400);
    await as(dev).del(`/chats/${ab}?for=me`).expect(404);
  });
});
