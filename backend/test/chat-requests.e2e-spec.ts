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
 * Username search, chat requests and group invites (Backend-39, D-19).
 *
 *   A ── shares a vault ── D            (family: chat directly)
 *   A, B, C, E share nothing           (strangers: request first)
 *
 * The cases follow the ticket's steps to reproduce, in order.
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

describe('Chat requests', () => {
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
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });

  let a: User, b: User, c: User, d: User, e: User;
  const sockets: WebSocket[] = [];

  async function signUp(email: string, name: string, username: string): Promise<User> {
    await q(
      `INSERT INTO email_otps (id, email, code_hash, expires_at)
       VALUES (uuid_generate_v7(), $1, $2, now() + interval '10 minutes')`,
      [email, hashToken(CODE)],
    );
    const res = await http().post('/api/v1/auth/verify').send({ email, code: CODE }).expect(200);
    await q(`UPDATE users SET name = $2, username = $3 WHERE id = $1`, [res.body.user.id, name, username]);
    return { token: res.body.accessToken, id: res.body.user.id };
  }

  /** A socket that collects frames; `next` waits for one that matches. */
  async function listen(u: User) {
    const ws = new WebSocket(`${base}${CHAT_WS_PATH}`, { headers: { Authorization: `Bearer ${u.token}` } });
    sockets.push(ws);
    const frames: Frame[] = [];
    ws.on('message', (data) => frames.push(JSON.parse(data.toString()) as Frame));
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    return {
      async next(match: (f: Frame) => boolean, timeoutMs = 3_000): Promise<Frame> {
        const until = Date.now() + timeoutMs;
        for (;;) {
          const i = frames.findIndex(match);
          if (i >= 0) return frames.splice(i, 1)[0]!;
          if (Date.now() > until) throw new Error(`no matching frame; had ${JSON.stringify(frames)}`);
          await new Promise((r) => setTimeout(r, 20));
        }
      },
    };
  }

  const pushJobs = async (event: string) =>
    (
      await q(
        `SELECT payload->>'requestId' AS id FROM scheduled_jobs
          WHERE kind = 'chat_invite_push' AND payload->>'event' = $1`,
        [event],
      )
    ).rows.map((r: { id: string }) => r.id);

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

    a = await signUp('a@example.com', 'Asha', 'a_user');
    b = await signUp('b@example.com', 'Bala', 'b_user');
    c = await signUp('c@example.com', 'Chitra', 'c_user');
    d = await signUp('d@example.com', 'Dev', 'd_user');
    e = await signUp('e@example.com', 'Esha', 'e_user');

    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, 'Family') RETURNING id`,
      [a.id],
    );
    await q(
      `INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'contributor')`,
      [rows[0].id, a.id, d.id],
    );
  }, 90_000);

  afterAll(async () => {
    for (const ws of sockets) ws.close();
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── Search ─────────────────────────────────────────────────────────────

  it('1. finds anyone by username prefix, with the relation and nothing private', async () => {
    const res = await as(a).get('/users/search?q=b_us').expect(200);
    expect(res.body.items).toEqual([
      { id: b.id, username: 'b_user', name: 'Bala', avatarUrl: null, relation: 'none' },
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/@example\.com|vault|phone/);

    const family = await as(a).get('/users/search?q=@D_U').expect(200);
    expect(family.body.items[0]).toMatchObject({ id: d.id, relation: 'family' });

    const all = await as(a).get('/users/search?q=_user').expect(200);
    expect(all.body.items).toEqual([]); // a prefix, not "contains"
    const mine = await as(a).get('/users/search?q=a_').expect(200);
    expect(mine.body.items).toEqual([]); // never the caller

    await as(a).get('/users/search?q=b').expect(400);
  });

  it('pages search results by username, never skipping or repeating', async () => {
    const first = await as(e).get('/users/search?q=__&limit=2').expect(200);
    expect(first.body.items).toEqual([]); // "_" is matched literally, not as a wildcard
    const p1 = await as(e).get('/users/search?q=a_&limit=1').expect(200);
    expect(p1.body.nextCursor).toBeNull();

    const ids: string[] = [];
    await q(`UPDATE users SET username = 'pg_' || substr(username::text, 1, 1) WHERE id = ANY($1)`, [
      [a.id, b.id, c.id, d.id],
    ]);
    let cursor: string | null = null;
    do {
      const res: request.Response = await as(e)
        .get(`/users/search?q=pg&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
        .expect(200);
      ids.push(...res.body.items.map((i: { username: string }) => i.username));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(ids).toEqual(['pg_a', 'pg_b', 'pg_c', 'pg_d']);
    await q(`UPDATE users SET username = substr(username::text, 4, 1) || '_user' WHERE id = ANY($1)`, [
      [a.id, b.id, c.id, d.id],
    ]);
  });

  // ─── Requests ───────────────────────────────────────────────────────────

  let requestAB: string;

  it('2. a stranger is asked first: 201, again 409, and no direct chat (403)', async () => {
    const res = await as(a).post('/chat-requests', { userId: b.id }).expect(201);
    expect(res.body.request).toMatchObject({
      kind: 'direct',
      box: 'sent',
      user: { id: b.id, username: 'b_user', name: 'Bala' },
      chat: null,
    });
    requestAB = res.body.request.id;

    await as(a).post('/chat-requests', { userId: b.id }).expect(409);
    await as(a).post('/chats/direct', { userId: b.id }).expect(403);
    await as(a).post('/chat-requests', { userId: randomUUID() }).expect(404);
    await as(a).post('/chat-requests', { userId: a.id }).expect(404);

    const rel = await as(a).get('/users/search?q=b_user').expect(200);
    expect(rel.body.items[0].relation).toBe('requested');
    const back = await as(b).get('/users/search?q=a_user').expect(200);
    expect(back.body.items[0].relation).toBe('incoming');
    expect(await pushJobs('created')).toContain(requestAB);
  });

  it('3. the recipient sees it, accepts, and both get the chat; the sender hears live', async () => {
    const aLive = await listen(a);

    expect((await as(b).get('/chat-requests/count').expect(200)).body).toEqual({ incoming: 1 });
    const inbox = await as(b).get('/chat-requests?box=incoming').expect(200);
    expect(inbox.body.items).toEqual([
      expect.objectContaining({ id: requestAB, box: 'incoming', user: expect.objectContaining({ id: a.id }) }),
    ]);
    const sent = await as(a).get('/chat-requests?box=sent').expect(200);
    expect(sent.body.items.map((r: { id: string }) => r.id)).toEqual([requestAB]);

    const accepted = await as(b).post(`/chat-requests/${requestAB}/accept`).expect(200);
    const chatId = accepted.body.chat.id;
    expect(accepted.body.chat).toMatchObject({ kind: 'direct', otherUserId: a.id });

    expect(await aLive.next((f) => f.type === 'chat_request.accepted')).toMatchObject({
      requestId: requestAB, byUserId: b.id, chatId,
    });
    expect(await pushJobs('accepted')).toContain(requestAB);

    const aList = await as(a).get('/chats').expect(200);
    expect(aList.body.items.map((x: { id: string }) => x.id)).toContain(chatId);
    const history = await as(a).get(`/chats/${chatId}/messages`).expect(200);
    expect(history.body.items[0].text).toBe('Bala accepted the chat request');

    // Now connected: chat directly, both ways, no more requests needed.
    await as(a).post('/chats/direct', { userId: b.id }).expect(200);
    await as(b)
      .post(`/chats/${chatId}/messages`, { clientId: randomUUID(), kind: 'text', body: 'hi!' })
      .expect(201);
    expect((await as(a).post('/chat-requests', { userId: b.id }).expect(200)).body.chat.id).toBe(chatId);
    const contacts = await as(a).get('/chats/contacts').expect(200);
    expect(contacts.body.items).toContainEqual(expect.objectContaining({ id: b.id, via: 'connected' }));
    expect((await as(a).get('/users/search?q=b_user').expect(200)).body.items[0].relation).toBe('connected');
    await as(b).post(`/chat-requests/${requestAB}/accept`).expect(404);
  });

  it('4. a deleted request stays "requested" for its sender, silently, and blocks a resend', async () => {
    const res = await as(c).post('/chat-requests', { userId: b.id }).expect(201);
    const id = res.body.request.id;
    const before = (await pushJobs('created')).length;

    await as(b).del(`/chat-requests/${id}`).expect(204);
    expect((await as(b).get('/chat-requests/count').expect(200)).body.incoming).toBe(0);
    expect((await as(b).get('/chat-requests?box=incoming').expect(200)).body.items).toEqual([]);

    expect((await as(c).get('/users/search?q=b_user').expect(200)).body.items[0].relation).toBe('requested');
    expect((await as(c).get('/chat-requests?box=sent').expect(200)).body.items.map((r: { id: string }) => r.id)).toEqual([id]);
    await as(c).post('/chat-requests', { userId: b.id }).expect(409);
    expect((await pushJobs('created')).length).toBe(before); // nothing queued by the delete or the 409

    // If B changes their mind, asking C accepts the open one.
    const back = await as(b).post('/chat-requests', { userId: c.id }).expect(200);
    expect(back.body.chat).toMatchObject({ kind: 'direct', otherUserId: c.id });
  });

  it('a sender may cancel and ask again later', async () => {
    const first = await as(e).post('/chat-requests', { userId: c.id }).expect(201);
    await as(c).del(`/chat-requests/${randomUUID()}`).expect(404);
    await as(e).del(`/chat-requests/${first.body.request.id}`).expect(204);
    expect((await as(c).get('/chat-requests/count').expect(200)).body.incoming).toBe(0);
    await as(e).post('/chat-requests', { userId: c.id }).expect(201);
  });

  it('5. family chats with no request at all', async () => {
    const before = (await q(`SELECT count(*)::int AS n FROM chat_requests`)).rows[0].n;
    const res = await as(a).post('/chat-requests', { userId: d.id }).expect(200);
    expect(res.body.chat).toMatchObject({ kind: 'direct', otherUserId: d.id });
    expect((await q(`SELECT count(*)::int AS n FROM chat_requests`)).rows[0].n).toBe(before);
  });

  // ─── Group invites ──────────────────────────────────────────────────────

  it('6. a group adds family and invites strangers, who see nothing until they accept', async () => {
    const eLive = await listen(e);
    const created = await as(a).post('/chats/groups', { title: 'Trip', memberIds: [d.id, e.id] }).expect(201);
    const group = created.body.id;
    expect(created.body).toMatchObject({ addedIds: [d.id], invitedIds: [e.id] });
    expect(created.body.members.map((m: { id: string }) => m.id).sort()).toEqual([a.id, d.id].sort());

    await as(a)
      .post(`/chats/${group}/messages`, { clientId: randomUUID(), kind: 'text', body: 'before E' })
      .expect(201);
    await as(e).get(`/chats/${group}`).expect(404);
    await as(e).get(`/chats/${group}/messages`).expect(404);

    const live = await eLive.next((f) => f.type === 'chat_request.created');
    expect(live).toMatchObject({ kind: 'group', chatId: group, fromUserId: a.id });
    const inbox = await as(e).get('/chat-requests?box=incoming').expect(200);
    const invite = inbox.body.items.find((r: { kind: string }) => r.kind === 'group');
    expect(invite).toMatchObject({ chat: { id: group, title: 'Trip' }, user: { id: a.id } });

    // Asked again: still one invite.
    const again = await as(a).post(`/chats/${group}/members`, { userIds: [e.id] }).expect(200);
    expect(again.body).toMatchObject({ added: 0, invitedIds: [e.id] });

    await as(e).post(`/chat-requests/${invite.id}/accept`).expect(200);
    const seen = await as(e).get(`/chats/${group}/messages`).expect(200);
    const texts = seen.body.items.map((m: { text: string }) => m.text);
    expect(texts).toContain('You joined');
    expect(texts).not.toContain('before E');
  });

  it('a deleted group invite is silent and not sent again', async () => {
    const created = await as(a).post('/chats/groups', { title: 'Quiet', memberIds: [c.id] }).expect(201);
    const group = created.body.id;
    const invite = (await as(c).get('/chat-requests?box=incoming').expect(200)).body.items.find(
      (r: { chat: { id: string } | null }) => r.chat?.id === group,
    );
    await as(c).del(`/chat-requests/${invite.id}`).expect(204);
    const again = await as(a).post(`/chats/${group}/members`, { userIds: [c.id] }).expect(200);
    expect(again.body.invitedIds).toEqual([c.id]);
    const inbox = (await as(c).get('/chat-requests?box=incoming').expect(200)).body.items;
    expect(inbox.filter((r: { chat: { id: string } | null }) => r.chat?.id === group)).toEqual([]);
  });

  // ─── Scale ──────────────────────────────────────────────────────────────

  it('searches 100,000 users in under 200 ms', async () => {
    await q(`
      INSERT INTO users (id, email, name, username)
      SELECT uuid_generate_v7(), 'load' || i || '@example.com', 'Load ' || i,
             'u' || lpad(i::text, 6, '0')
        FROM generate_series(1, 100000) i
    `);
    await q(`ANALYZE users`);

    await as(a).get('/users/search?q=u0').expect(200); // warm
    const started = performance.now();
    const res = await as(a).get('/users/search?q=u05&limit=50').expect(200);
    const ms = performance.now() - started;
    expect(res.body.items).toHaveLength(50);
    expect(res.body.items[0].username).toBe('u050000');

    const plan = await q(
      `EXPLAIN (ANALYZE, FORMAT TEXT)
       SELECT id FROM users
        WHERE deleted_at IS NULL AND (username::text COLLATE "C") LIKE ('u05' || '%') COLLATE "C"
        ORDER BY (username::text COLLATE "C") LIMIT 51`,
    );
    const text = plan.rows.map((r: Record<string, string>) => r['QUERY PLAN']).join('\n');
    console.log(`search over 100k users: ${ms.toFixed(1)} ms\n${text}`);
    expect(text).toContain('ix_users_username_prefix');
    expect(ms).toBeLessThan(200);
  }, 120_000);
});
