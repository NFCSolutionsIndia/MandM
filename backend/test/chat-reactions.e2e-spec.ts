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
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { CHAT_WS_PATH } from '../src/chats/chat.gateway.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-54: edit a message, emoji reactions, star messages.
 *
 *   Asha ── direct chat ── Bina          (all three share the "Family" vault)
 *   Asha, Bina, Carl ── group "Cousins"
 *   Dev                                  (in no chat with them: 404)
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
  async silent(match: (f: Frame) => boolean, ms = 400) {
    await new Promise((r) => setTimeout(r, ms));
    expect(this.frames.filter(match)).toEqual([]);
  }
  close() {
    this.ws.close();
  }
}

describe('Edit, reactions and stars (Backend-54)', () => {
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
    put: (p: string, body: object = {}) =>
      http().put(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });
  const text = (u: User, chatId: string, body: string, extra: object = {}) =>
    as(u).post(`/chats/${chatId}/messages`, { clientId: randomUUID(), kind: 'text', body, ...extra });

  let asha: User, bina: User, carl: User, dev: User;
  let direct: string, group: string;
  const phones: Phone[] = [];
  const phone = async (u: User) => {
    const p = await Phone.open(base, u.token);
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
  }

  /** The message as `u` sees it in GET messages. */
  async function seen(u: User, chatId: string, id: string) {
    const res = await as(u).get(`/chats/${chatId}/messages?limit=100`).expect(200);
    return res.body.items.find((m: { id: string }) => m.id === id);
  }

  /** Move a message `minutes` into the past (and everyone's join before it). */
  async function age(chatId: string, id: string, minutes: number) {
    await q(`UPDATE conversation_members SET joined_at = now() - interval '1 day' WHERE conversation_id = $1`, [chatId]);
    await q(`UPDATE messages SET created_at = now() - make_interval(mins => $2) WHERE id = $1`, [id, minutes]);
  }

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
    await family(asha, bina, carl);
    await family(dev);

    direct = (await as(asha).post('/chats/direct', { userId: bina.id }).expect(200)).body.chat.id;
    group = (await as(asha).post('/chats/groups', { title: 'Cousins', memberIds: [bina.id, carl.id] }).expect(201)).body.id;
  }, 90_000);

  afterEach(() => {
    while (phones.length) phones.pop()!.close();
  });

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── Edit ───────────────────────────────────────────────────────────────

  let hi: string;

  it('step 1: Asha edits "Hi" to "Hi there"; Bina sees it in GET, the quote, the list and message.edited; no new push', async () => {
    hi = (await text(asha, direct, 'Hi').expect(201)).body.id;
    expect((await seen(asha, direct, hi))).toMatchObject({ editedAt: null, reactions: [], starred: false });
    const reply = (await text(bina, direct, 'Hello!', { replyToId: hi }).expect(201)).body.id;
    const pushes = async () => (await q(`SELECT count(*)::int AS n FROM scheduled_jobs WHERE kind = 'chat_push'`)).rows[0].n;
    const before = await pushes();
    const b = await phone(bina);

    const res = await as(asha).patch(`/messages/${hi}`, { body: '  Hi there  ' }).expect(200);
    expect(res.body).toMatchObject({ id: hi, text: 'Hi there', mine: true, kind: 'text' });
    expect(Date.parse(res.body.editedAt)).toBeGreaterThan(Date.parse(res.body.createdAt) - 1);

    const frame = await b.next((f) => f.type === 'message.edited');
    expect(frame).toEqual({ type: 'message.edited', chatId: direct, messageId: hi, body: 'Hi there', editedAt: res.body.editedAt });

    expect(await seen(bina, direct, hi)).toMatchObject({ text: 'Hi there', editedAt: res.body.editedAt });
    expect((await seen(bina, direct, reply)).replyTo).toMatchObject({ id: hi, text: 'Hi there' });
    expect(await pushes()).toBe(before);

    // Unchanged: 200, no event, editedAt as it was.
    const same = await as(asha).patch(`/messages/${hi}`, { body: 'Hi there' }).expect(200);
    expect(same.body.editedAt).toBe(res.body.editedAt);
    await b.silent((f) => f.type === 'message.edited');
  });

  it('the chat list preview shows the edited text', async () => {
    const last = await text(asha, group, 'See you at 6').expect(201);
    await as(asha).patch(`/messages/${last.body.id}`, { body: 'See you at 7' }).expect(200);
    const list = await as(carl).get('/chats').expect(200);
    expect(list.body.items.find((c: { id: string }) => c.id === group).lastMessage.preview).toBe('See you at 7');
  });

  it('step 2: after 15 minutes 409 edit_window_passed; someone else\'s 403 not_mine; other kinds 400; deleted 409; strangers 404', async () => {
    const late = (await text(asha, direct, 'Late').expect(201)).body.id;
    await age(direct, late, 16);
    const passed = await as(asha).patch(`/messages/${late}`, { body: 'Later' }).expect(409);
    expect(passed.body.code).toBe('edit_window_passed');
    await age(direct, late, 14);
    await as(asha).patch(`/messages/${late}`, { body: 'Just in time' }).expect(200);

    const notMine = await as(bina).patch(`/messages/${hi}`, { body: 'Mine now' }).expect(403);
    expect(notMine.body.code).toBe('not_mine');

    const place = await as(asha)
      .post(`/chats/${direct}/messages`, { clientId: randomUUID(), kind: 'location', location: { lat: 17.36, lng: 78.47 } })
      .expect(201);
    const kind = await as(asha).patch(`/messages/${place.body.id}`, { body: 'Somewhere' }).expect(400);
    expect(kind.body.errors[0].field).toBe('body');

    const gone = (await text(asha, direct, 'Oops').expect(201)).body.id;
    await as(asha).del(`/messages/${gone}?for=everyone`).expect(204);
    const deleted = await as(asha).patch(`/messages/${gone}`, { body: 'Back' }).expect(409);
    expect(deleted.body.code).toBe('message_deleted');

    await as(dev).patch(`/messages/${hi}`, { body: 'x' }).expect(404);
    await as(asha).patch(`/messages/${hi}`, { body: '   ' }).expect(400);
  });

  // ─── Reactions ──────────────────────────────────────────────────────────

  let party: string;

  it('step 3: Bina ❤️ and Asha 👍: each sees both, with their own "mine", in GET and message.reaction', async () => {
    party = (await text(asha, direct, 'Party at ours on Saturday').expect(201)).body.id;
    const a = await phone(asha);
    const b = await phone(bina);

    const first = await as(bina).put(`/messages/${party}/reaction`, { emoji: '❤️' }).expect(200);
    expect(first.body.reactions).toEqual([{ emoji: '❤️', count: 1, mine: true }]);
    expect(await a.next((f) => f.type === 'message.reaction')).toEqual({
      type: 'message.reaction', chatId: direct, messageId: party, reactions: [{ emoji: '❤️', count: 1, mine: false }],
    });
    await b.next((f) => f.type === 'message.reaction');

    const second = await as(asha).put(`/messages/${party}/reaction`, { emoji: '👍' }).expect(200);
    expect(second.body.reactions).toEqual([
      { emoji: '❤️', count: 1, mine: false },
      { emoji: '👍', count: 1, mine: true },
    ]);
    expect((await b.next((f) => f.type === 'message.reaction')).reactions).toEqual([
      { emoji: '❤️', count: 1, mine: true },
      { emoji: '👍', count: 1, mine: false },
    ]);
    expect((await seen(asha, direct, party)).reactions).toEqual(second.body.reactions);
    expect((await seen(bina, direct, party)).reactions).toEqual([
      { emoji: '❤️', count: 1, mine: true },
      { emoji: '👍', count: 1, mine: false },
    ]);

    const who = await as(asha).get(`/messages/${party}/reactions`).expect(200);
    expect(who.body.items).toEqual([
      { userId: asha.id, name: 'You', avatarUrl: null, emoji: '👍' },
      { userId: bina.id, name: 'Bina', avatarUrl: null, emoji: '❤️' },
    ]);
    await as(dev).get(`/messages/${party}/reactions`).expect(404);
  });

  it('step 4: Bina 😂 replaces her ❤️; DELETE takes it back; the same emoji counts together', async () => {
    const replaced = await as(bina).put(`/messages/${party}/reaction`, { emoji: '😂' }).expect(200);
    expect(replaced.body.reactions).toEqual([
      { emoji: '👍', count: 1, mine: false },
      { emoji: '😂', count: 1, mine: true },
    ]);
    const removed = await as(bina).del(`/messages/${party}/reaction`).expect(200);
    expect(removed.body.reactions).toEqual([{ emoji: '👍', count: 1, mine: false }]);
    await as(bina).del(`/messages/${party}/reaction`).expect(200); // nothing to take back: still fine

    const together = await as(bina).put(`/messages/${party}/reaction`, { emoji: '👍' }).expect(200);
    expect(together.body.reactions).toEqual([{ emoji: '👍', count: 2, mine: true }]);
  });

  it('refuses a non-emoji, a system line, a group I left (read_only), a block (chat_blocked) and strangers', async () => {
    for (const emoji of ['ok', '👍👍', '', '1']) {
      await as(bina).put(`/messages/${party}/reaction`, { emoji }).expect(400);
    }
    const system = await as(asha).get(`/chats/${group}/messages?limit=100`).expect(200);
    const line = system.body.items.find((m: { kind: string }) => m.kind === 'system');
    const sys = await as(asha).put(`/messages/${line.id}/reaction`, { emoji: '👍' }).expect(400);
    expect(sys.body.errors[0].field).toBe('messageId');

    const groupMsg = (await text(asha, group, 'Cake?').expect(201)).body.id;
    await as(carl).del(`/chats/${group}/members/${carl.id}`).expect(204);
    const left = await as(carl).put(`/messages/${groupMsg}/reaction`, { emoji: '🎂' }).expect(403);
    expect(left.body.code).toBe('read_only');
    // Leaving does not hide what Carl could read: he may still star it.
    await as(carl).put(`/messages/${groupMsg}/star`).expect(204);

    await as(asha).post(`/users/${bina.id}/block`).expect(204);
    const blocked = await as(bina).put(`/messages/${party}/reaction`, { emoji: '😮' }).expect(403);
    expect(blocked.body.code).toBe('chat_blocked');
    const editBlocked = await as(asha).patch(`/messages/${party}`, { body: 'Party at yours' }).expect(403);
    expect(editBlocked.body.code).toBe('chat_blocked');
    await as(asha).del(`/users/${bina.id}/block`).expect(204);

    await as(dev).put(`/messages/${party}/reaction`, { emoji: '👍' }).expect(404);
  });

  it('step 5: deleted for everyone, a message loses its reactions and stars, and takes no new ones', async () => {
    await as(asha).put(`/messages/${party}/star`).expect(204);
    await as(asha).del(`/messages/${party}?for=everyone`).expect(204);
    expect(await seen(bina, direct, party)).toMatchObject({ deleted: true, reactions: [], starred: false });
    expect(await seen(asha, direct, party)).toMatchObject({ deleted: true, reactions: [], starred: false, editedAt: null });
    const { rows } = await q(`SELECT count(*)::int AS n FROM message_reactions WHERE message_id = $1`, [party]);
    expect(rows[0].n).toBe(0);
    const again = await as(bina).put(`/messages/${party}/reaction`, { emoji: '😢' }).expect(409);
    expect(again.body.code).toBe('message_deleted');
    const star = await as(asha).put(`/messages/${party}/star`).expect(409);
    expect(star.body.code).toBe('message_deleted');
  });

  // ─── Stars ──────────────────────────────────────────────────────────────

  it('step 6: Asha stars a message: in her starred lists, starred for her only, no event; DELETE unstars', async () => {
    const recipe = (await text(bina, direct, 'Recipe: 2 cups rice').expect(201)).body.id;
    const b = await phone(bina);

    await as(asha).put(`/messages/${recipe}/star`).expect(204);
    await as(asha).put(`/messages/${recipe}/star`).expect(204); // idempotent
    await b.silent(() => true);

    expect((await seen(asha, direct, recipe)).starred).toBe(true);
    expect((await seen(bina, direct, recipe)).starred).toBe(false);

    const all = await as(asha).get('/messages/starred').expect(200);
    expect(all.body.items[0]).toMatchObject({ id: recipe, chatId: direct, chatTitle: 'Bina', text: 'Recipe: 2 cups rice', starred: true });
    const one = await as(asha).get(`/chats/${direct}/messages/starred`).expect(200);
    expect(one.body.items.map((m: { id: string }) => m.id)).toEqual([recipe]);
    expect((await as(bina).get('/messages/starred').expect(200)).body.items).toEqual([]);
    await as(dev).get(`/chats/${direct}/messages/starred`).expect(404);
    await as(dev).put(`/messages/${recipe}/star`).expect(404);

    await as(asha).del(`/messages/${recipe}/star`).expect(204);
    await as(asha).del(`/messages/${recipe}/star`).expect(204);
    expect((await as(asha).get(`/chats/${direct}/messages/starred`).expect(200)).body.items).toEqual([]);
  });

  it('the starred list pages by keyset, groups get their title, and messages I can no longer see drop out', async () => {
    const ids = [];
    for (const body of ['one', 'two', 'three']) ids.push((await text(bina, direct, body).expect(201)).body.id);
    const inGroup = (await text(bina, group, 'group one').expect(201)).body.id;
    for (const id of [...ids, inGroup]) await as(asha).put(`/messages/${id}/star`).expect(204);

    const seenIds: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: request.Response = await as(asha)
        .get(`/messages/starred?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
        .expect(200);
      seenIds.push(...res.body.items.map((m: { id: string }) => m.id));
      for (const m of res.body.items) expect(m.chatTitle).toBe(m.chatId === group ? 'Cousins' : 'Bina');
      cursor = res.body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(2);
    expect(seenIds.sort()).toEqual([...ids, inGroup].sort());
    await as(asha).get('/messages/starred?cursor=forged').expect(400);

    // Deleted for me: gone from the list, and starring it again is 404.
    await as(asha).del(`/messages/${ids[0]}?for=me`).expect(204);
    await as(asha).put(`/messages/${ids[0]}/star`).expect(404);
    // Clear chat: everything starred in it drops out too.
    await as(asha).post(`/chats/${direct}/clear`).expect(204);
    const left = await as(asha).get('/messages/starred').expect(200);
    expect(left.body.items.map((m: { id: string }) => m.id)).toEqual([inGroup]);
    await as(asha).put(`/messages/${ids[1]}/star`).expect(404);
  });

  it('only the functions write reactions; a star is only ever my own (RLS)', async () => {
    const msg = (await text(asha, group, 'RLS check').expect(201)).body.id;
    const client = await harness.appPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [bina.id]);
      await expect(
        client.query(`INSERT INTO message_reactions (message_id, user_id, emoji) VALUES ($1, $2, '👍')`, [msg, bina.id]),
      ).rejects.toThrow(/permission denied/);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [bina.id]);
      await expect(
        client.query(`INSERT INTO message_stars (user_id, message_id) VALUES ($1, $2)`, [asha.id, msg]),
      ).rejects.toThrow(/row-level security/);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
