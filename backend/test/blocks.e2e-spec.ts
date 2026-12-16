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
 * Backend-42: block, unblock, blocked list, report (D-22 defaults).
 *
 *   Asha, Bina, Meena share a vault (family). Asha and Bina have a direct chat
 *   and a group with Meena, all from before any block.
 *   Carl shares nothing with anyone.
 */

class FakeStorage {
  get configured() {
    return true;
  }
  async presignDownload(key: string) {
    return { url: `https://fake.r2/${key}?download=1`, expiresInSeconds: 300 };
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
  async silent(match: (f: Frame) => boolean, ms = 500) {
    await new Promise((r) => setTimeout(r, ms));
    expect(this.frames.filter(match)).toEqual([]);
  }
  close() {
    this.ws.close();
  }
}

describe('Block and report (Backend-42)', () => {
  let app: INestApplication;
  let harness: Harness;
  let base: string;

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
  const say = (u: User, chatId: string, body: string) =>
    as(u).post(`/chats/${chatId}/messages`, { clientId: randomUUID(), kind: 'text', body });

  let asha: User, bina: User, meena: User, carl: User;
  let direct: string;
  let oldGroup: string;
  const phones: Phone[] = [];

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

  async function vault(owner: User, ...others: User[]): Promise<string> {
    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, 'Family') RETURNING id`,
      [owner.id],
    );
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0].id, owner.id]);
    for (const o of others) {
      await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'contributor')`, [rows[0].id, o.id]);
    }
    return rows[0].id;
  }

  async function avatar(u: User, vaultId: string) {
    const { rows } = await q(
      `INSERT INTO media_assets (id, vault_id, owner_id, purpose, kind, mime, bytes, storage_key, checksum_sha256)
       VALUES (uuid_generate_v7(), $1, $2, 'avatar', 'image', 'image/jpeg', 100, $3, repeat('a', 64))
       RETURNING id`,
      [vaultId, u.id, `avatar/${u.id}/original`],
    );
    await as(u).patch('/users/me', { avatarMediaId: rows[0].id }).expect(200);
  }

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
      .useValue(new FakeStorage())
      .compile();
    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.listen(0, '127.0.0.1');
    base = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    meena = await signUp('meena@example.com', 'Meena');
    carl = await signUp('carl@example.com', 'Carl');
    const fam = await vault(asha, bina, meena);
    await vault(carl);
    await avatar(bina, fam);
    await as(bina).patch('/users/me', { about: 'Bina here' }).expect(200);
    await q(`UPDATE users SET last_seen_at = now() WHERE id = $1`, [bina.id]);

    direct = (await as(asha).post('/chats/direct', { userId: bina.id }).expect(200)).body.chat.id;
    await say(asha, direct, 'hi Bina').expect(201);
    oldGroup = (await as(asha).post('/chats/groups', { title: 'Old', memberIds: [bina.id, meena.id] }).expect(201)).body.id;
  }, 90_000);

  afterEach(() => {
    while (phones.length) phones.pop()!.close();
  });

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── Block ──────────────────────────────────────────────────────────────

  it('step 1: Bina blocks Asha (204, again 204); yourself is 400, unknown 404', async () => {
    await as(bina).post(`/users/${asha.id}/block`).expect(204);
    await as(bina).post(`/users/${asha.id}/block`).expect(204);
    await as(bina).post(`/users/${bina.id}/block`).expect(400);
    await as(bina).post(`/users/${randomUUID()}/block`).expect(404);
    await as(bina).post('/users/not-a-uuid/block').expect(400);
  });

  it('step 1: neither can write in their direct chat (403 chat_blocked)', async () => {
    const res = await say(asha, direct, 'are you there?').expect(403);
    expect(res.body).toMatchObject({ code: 'chat_blocked' });
    expect((await say(bina, direct, 'hello?').expect(403)).body.code).toBe('chat_blocked');
  });

  it('step 2: no chat request and no direct chat across the block', async () => {
    await as(asha).post('/chat-requests', { userId: bina.id }).expect(403);
    await as(bina).post('/chat-requests', { userId: asha.id }).expect(403);
    await as(asha).post('/chats/direct', { userId: bina.id }).expect(403);
  });

  it('step 2: a new group leaves Bina out, silently', async () => {
    const res = await as(asha).post('/chats/groups', { title: 'New', memberIds: [bina.id, meena.id] }).expect(201);
    expect(res.body.addedIds).toEqual([meena.id]);
    expect(res.body.invitedIds).toEqual([]);
    expect(res.body.members.map((m: { id: string }) => m.id)).not.toContain(bina.id);
    expect((await as(bina).get('/chat-requests/count')).body.incoming).toBe(0);
  });

  it('adding Bina to a group Asha runs does nothing either', async () => {
    const g = (await as(asha).post('/chats/groups', { title: 'Another', memberIds: [meena.id] }).expect(201)).body.id;
    const res = await as(asha).post(`/chats/${g}/members`, { userIds: [bina.id] }).expect(200);
    expect(res.body).toMatchObject({ added: 0, addedIds: [], invitedIds: [] });
  });

  it('groups both were already in are unchanged', async () => {
    await say(asha, oldGroup, 'still here').expect(201);
    await say(bina, oldGroup, 'me too').expect(201);
  });

  it("step 3: Asha sees no photo, About, online or last seen of Bina; the block shows as byThem", async () => {
    const res = await as(asha).get(`/chats/${direct}/info`).expect(200);
    expect(res.body.user).toMatchObject({
      id: bina.id, name: 'Bina', avatarUrl: null, avatarFullUrl: null, about: null,
      aboutUpdatedAt: null, lastSeenAt: null, online: false,
    });
    expect(res.body.blocked).toEqual({ byMe: false, byThem: true });
  });

  it('Bina still sees Asha, and "You blocked this contact" (byMe)', async () => {
    const res = await as(bina).get(`/chats/${direct}/info`).expect(200);
    expect(res.body.user.id).toBe(asha.id);
    expect(res.body.blocked).toEqual({ byMe: true, byThem: false });
  });

  it('the chat stays in both lists; Asha sees it without Bina\'s photo', async () => {
    const ashaList = await as(asha).get('/chats').expect(200);
    const row = ashaList.body.items.find((c: { id: string }) => c.id === direct);
    expect(row).toMatchObject({ title: 'Bina', avatarUrl: null });
    const binaList = await as(bina).get('/chats').expect(200);
    expect(binaList.body.items.map((c: { id: string }) => c.id)).toContain(direct);

    const group = await as(asha).get(`/chats/${oldGroup}`).expect(200);
    expect(group.body.members.find((m: { id: string }) => m.id === bina.id)).toMatchObject({
      avatarUrl: null, lastSeenAt: null, online: false,
    });
    // Meena did nothing: she still sees Bina's photo.
    const meenaView = await as(meena).get(`/chats/${oldGroup}`).expect(200);
    expect(meenaView.body.members.find((m: { id: string }) => m.id === bina.id).avatarUrl).toEqual(expect.stringContaining('fake.r2'));
  });

  it('search: Bina no longer finds Asha; Asha finds Bina without a photo', async () => {
    expect((await as(bina).get('/users/search?q=asha').expect(200)).body.items).toEqual([]);
    const found = await as(asha).get('/users/search?q=bina').expect(200);
    expect(found.body.items).toEqual([expect.objectContaining({ id: bina.id, avatarUrl: null })]);
  });

  it('New chat contacts leave out blocked people, both ways', async () => {
    const a = await as(asha).get('/chats/contacts').expect(200);
    expect(a.body.items.map((c: { id: string }) => c.id)).not.toContain(bina.id);
    const b = await as(bina).get('/chats/contacts').expect(200);
    expect(b.body.items.map((c: { id: string }) => c.id)).not.toContain(asha.id);
    expect(b.body.items.map((c: { id: string }) => c.id)).toContain(meena.id);
  });

  it('no typing either way across the block; Meena still gets it', async () => {
    const b = await phone(bina);
    const m = await phone(meena);
    const a = await phone(asha);
    a.send({ type: 'typing', chatId: oldGroup });
    await m.next((f) => f.type === 'typing' && f.userId === asha.id);
    await b.silent((f) => f.type === 'typing');
  });

  it('no presence either way across the block', async () => {
    const b = await phone(bina);
    const m = await phone(meena);
    const a = await phone(asha);
    await m.next((f) => f.type === 'presence' && f.userId === asha.id && f.online === true);
    await b.silent((f) => f.type === 'presence' && f.userId === asha.id);
    a.close();
  });

  // ─── Requests already open ──────────────────────────────────────────────

  it("blocking hides the blocked person's open request; they still see Requested and cannot ask again", async () => {
    await as(carl).post('/chat-requests', { userId: bina.id }).expect(201);
    expect((await as(bina).get('/chat-requests/count')).body.incoming).toBe(1);

    await as(bina).post(`/users/${carl.id}/block`).expect(204);
    expect((await as(bina).get('/chat-requests/count')).body.incoming).toBe(0);
    expect((await as(bina).get('/chat-requests?box=incoming')).body.items).toEqual([]);
    expect((await as(carl).get('/users/search?q=bina')).body.items[0].relation).toBe('requested');
    await as(carl).post('/chat-requests', { userId: bina.id }).expect(403);
  });

  // ─── List ───────────────────────────────────────────────────────────────

  it('step 4: GET /users/me/blocked lists the people I blocked, newest first, paged', async () => {
    const all = await as(bina).get('/users/me/blocked').expect(200);
    expect(all.body.items).toEqual([
      { id: carl.id, name: 'Carl', username: 'carl', avatarUrl: null, blockedAt: expect.any(String) },
      { id: asha.id, name: 'Asha', username: 'asha', avatarUrl: null, blockedAt: expect.any(String) },
    ]);
    const first = await as(bina).get('/users/me/blocked?limit=1').expect(200);
    expect(first.body.items.map((i: { id: string }) => i.id)).toEqual([carl.id]);
    const second = await as(bina).get(`/users/me/blocked?limit=1&cursor=${first.body.nextCursor}`).expect(200);
    expect(second.body.items.map((i: { id: string }) => i.id)).toEqual([asha.id]);
    expect(second.body.nextCursor).toBeNull();

    expect((await as(asha).get('/users/me/blocked')).body.items).toEqual([]);
  });

  it('the block list is the blocker\'s only: the app role cannot see who blocked it', async () => {
    const { rows } = await q(`SELECT count(*)::int AS n FROM user_blocks WHERE blocked_id = $1`, [asha.id]);
    expect(rows[0].n).toBe(1);
    // Through the API role, as Asha: nothing.
    const res = await as(asha).get('/users/me/blocked').expect(200);
    expect(res.body.items).toHaveLength(0);
  });

  // ─── Unblock ────────────────────────────────────────────────────────────

  it('step 4: unblock restores everything; nothing is re-delivered', async () => {
    await as(bina).del(`/users/${asha.id}/block`).expect(204);
    await as(bina).del(`/users/${asha.id}/block`).expect(204);

    const before = (await as(bina).get(`/chats/${direct}/messages`)).body.items.map((m: { text: string }) => m.text);
    expect(before).toEqual(['hi Bina']);

    await say(asha, direct, 'back again').expect(201);
    const info = await as(asha).get(`/chats/${direct}/info`).expect(200);
    expect(info.body.user).toMatchObject({ about: 'Bina here', avatarUrl: expect.stringContaining('fake.r2') });
    expect(info.body.user.lastSeenAt).toEqual(expect.any(String));
    expect(info.body.blocked).toEqual({ byMe: false, byThem: false });
    expect((await as(bina).get('/users/search?q=asha')).body.items).toHaveLength(1);
  });

  // ─── Report ─────────────────────────────────────────────────────────────

  it('step 5: report with block: true stores the last 5 messages they sent me and blocks', async () => {
    const chat = (await as(meena).post('/chats/direct', { userId: asha.id }).expect(200)).body.chat.id;
    const sent: string[] = [];
    for (let i = 1; i <= 6; i++) sent.push((await say(asha, chat, `spam ${i}`).expect(201)).body.id);
    await say(meena, chat, 'stop').expect(201);

    const res = await as(meena)
      .post(`/users/${asha.id}/report`, { reason: 'spam', note: '  sends ads  ', block: true })
      .expect(201);
    expect(res.body).toEqual({ id: expect.any(String), blocked: true });

    const { rows } = await q(`SELECT reporter_id, reported_id, reason, note, message_ids, status FROM user_reports WHERE id = $1`, [res.body.id]);
    expect(rows[0]).toEqual({
      reporter_id: meena.id, reported_id: asha.id, reason: 'spam', note: 'sends ads',
      message_ids: sent.slice(1).reverse(), status: 'open',
    });
    expect((await say(asha, chat, 'spam 7').expect(403)).body.code).toBe('chat_blocked');
  });

  it('a report without block does not block; a report with no chat has no messages', async () => {
    const res = await as(carl).post(`/users/${meena.id}/report`, { reason: 'other' }).expect(201);
    expect(res.body.blocked).toBe(false);
    const { rows } = await q(`SELECT message_ids, note FROM user_reports WHERE id = $1`, [res.body.id]);
    expect(rows[0]).toEqual({ message_ids: [], note: null });
    expect((await as(meena).get('/users/me/blocked')).body.items.map((i: { id: string }) => i.id)).toEqual([asha.id]);
  });

  it.each([
    ['an unknown reason', { reason: 'rude' }],
    ['no reason', {}],
    ['a 501-character note', { reason: 'other', note: 'x'.repeat(501) }],
    ['an unknown field', { reason: 'spam', extra: 1 }],
  ])('refuses %s (400)', async (_label, body) => {
    await as(carl).post(`/users/${meena.id}/report`, body).expect(400);
  });

  it('reporting yourself is 400, an unknown user 404', async () => {
    await as(carl).post(`/users/${carl.id}/report`, { reason: 'spam' }).expect(400);
    await as(carl).post(`/users/${randomUUID()}/report`, { reason: 'spam' }).expect(404);
  });

  it('blocks, unblocks and reports are audit-logged', async () => {
    const { rows } = await q(
      `SELECT action, actor_id, resource_id FROM audit_logs
        WHERE action IN ('user.blocked', 'user.unblocked', 'user.reported') ORDER BY created_at`,
    );
    // Rows of one transaction share created_at, so compare as a set.
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => [r.action, r.actor_id, r.resource_id])).toEqual(expect.arrayContaining([
      ['user.blocked', bina.id, asha.id],
      ['user.blocked', bina.id, carl.id],
      ['user.unblocked', bina.id, asha.id],
      ['user.reported', meena.id, asha.id],
      ['user.blocked', meena.id, asha.id],
      ['user.reported', carl.id, meena.id],
    ]));
  });

  it('needs a session', async () => {
    await http().post(`/api/v1/users/${asha.id}/block`).expect(401);
    await http().get('/api/v1/users/me/blocked').expect(401);
  });
});
