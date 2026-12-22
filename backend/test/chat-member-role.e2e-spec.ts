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
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-47: make / dismiss group admin, member relations in GET /chats/{id},
 * and GET /users/{id}/profile for a group co-member.
 *
 *   Asha ── vault ── Bina        (family; Asha–Bina direct chat)
 *   Asha ── vault ── Carl        (family; no direct chat)
 *   Group G: Asha (admin), Bina, Carl. Bina and Carl share ONLY the group.
 *   Xena: shares nothing with anyone (404 everywhere).
 */

type User = { token: string; id: string };
type Frame = Record<string, unknown> & { type: string };
type Member = { id: string; role: string; relation: string; directChatId: string | null; about: string | null };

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

describe('Group admin roles and member profiles (Backend-47)', () => {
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
    patch: (p: string, body: object) =>
      http().patch(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });

  let asha: User, bina: User, carl: User, xena: User;
  let ab: string; // Asha–Bina direct
  let g: string; // Asha (admin), Bina, Carl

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

  const setRole = (u: User, chatId: string, userId: string, role: string) =>
    as(u).patch(`/chats/${chatId}/members/${userId}`, { role });

  const members = async (u: User, chatId: string) =>
    (await as(u).get(`/chats/${chatId}`).expect(200)).body.members as Member[];
  const member = async (u: User, chatId: string, id: string) => {
    const m = (await members(u, chatId)).find((x) => x.id === id);
    expect(m).toBeDefined();
    return m!;
  };

  const systemTexts = async (u: User, chatId: string) =>
    ((await as(u).get(`/chats/${chatId}/messages?limit=100`).expect(200)).body.items as { kind: string; text: string }[])
      .filter((m) => m.kind === 'system')
      .map((m) => m.text);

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

    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.listen(0, '127.0.0.1');
    base = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    carl = await signUp('carl@example.com', 'Carl');
    xena = await signUp('xena@example.com', 'Xena');
    await vault(asha, bina);
    await vault(asha, carl);
    await vault(xena);

    ab = (await as(asha).post('/chats/direct', { userId: bina.id }).expect(200)).body.chat.id;
    const created = await as(asha).post('/chats/groups', { title: 'G', memberIds: [bina.id, carl.id] }).expect(201);
    g = created.body.id;
    expect(created.body.addedIds.sort()).toEqual([bina.id, carl.id].sort());

    await as(carl).patch('/users/me', { about: 'At the gym' }).expect(200);
    await as(bina).patch('/users/me', { about: 'Busy' }).expect(200);
  }, 90_000);

  afterAll(async () => {
    for (const p of phones) p.close();
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── Roles ──────────────────────────────────────────────────────────────

  it('step 1: an admin makes a member admin; system message; every member gets chat.updated', async () => {
    const [pa, pb, pc] = [await phone(asha), await phone(bina), await phone(carl)];

    const res = await setRole(asha, g, bina.id, 'admin').expect(200);
    expect(res.body.chat.id).toBe(g);
    expect(res.body.chat.members.find((m: Member) => m.id === bina.id).role).toBe('admin');
    expect((await member(carl, g, bina.id)).role).toBe('admin');

    for (const p of [pa, pb, pc]) {
      await p.next((f) => f.type === 'chat.updated' && f.chatId === g);
    }

    expect(await systemTexts(carl, g)).toContain('Asha made Bina an admin');
    expect(await systemTexts(bina, g)).toContain('Asha made you an admin');
    expect(await systemTexts(asha, g)).toContain('You made Bina an admin');
  });

  it('the same role again is 200 with no new system message', async () => {
    const before = (await systemTexts(asha, g)).length;
    const res = await setRole(asha, g, bina.id, 'admin').expect(200);
    expect(res.body.chat.members.find((m: Member) => m.id === bina.id).role).toBe('admin');
    expect((await systemTexts(asha, g)).length).toBe(before);
  });

  it('step 2: a member who is not an admin gets 403', async () => {
    const res = await setRole(carl, g, asha.id, 'member').expect(403);
    expect(res.body.message).toMatch(/admin/);
    await setRole(carl, g, carl.id, 'admin').expect(403);
    expect((await member(asha, g, asha.id)).role).toBe('admin');
  });

  it('step 3: an admin dismisses another; the last admin cannot step down (409)', async () => {
    await setRole(bina, g, asha.id, 'member').expect(200);
    expect((await member(asha, g, asha.id)).role).toBe('member');
    expect(await systemTexts(carl, g)).toContain('Bina dismissed Asha as admin');
    expect(await systemTexts(asha, g)).toContain('Bina dismissed you as admin');

    // Asha is no longer an admin.
    await setRole(asha, g, carl.id, 'admin').expect(403);

    const last = await setRole(bina, g, bina.id, 'member').expect(409);
    expect(last.body.message).toBe('a group needs an admin');
    expect((await member(bina, g, bina.id)).role).toBe('admin');
  });

  it('an admin may step down while another admin remains', async () => {
    await setRole(bina, g, asha.id, 'admin').expect(200);
    await setRole(asha, g, asha.id, 'member').expect(200);
    expect(await systemTexts(carl, g)).toContain('Asha stepped down as admin');
    expect(await systemTexts(asha, g)).toContain('You stepped down as admin');
    // Bina is the only admin again; put Asha back for the rest.
    await setRole(bina, g, asha.id, 'admin').expect(200);
  });

  it('a direct chat is 400; someone not in the group is 404; a stranger caller is 404; a bad role is 400', async () => {
    await setRole(asha, ab, bina.id, 'admin').expect(400);
    await setRole(asha, g, xena.id, 'admin').expect(404);
    await setRole(asha, g, randomUUID(), 'admin').expect(404);
    await setRole(xena, g, bina.id, 'member').expect(404);
    await setRole(asha, randomUUID(), bina.id, 'member').expect(404);
    await setRole(asha, g, bina.id, 'owner').expect(400);
    await as(asha).patch(`/chats/${g}/members/${bina.id}`, {}).expect(400);
  });

  it('someone who left the group cannot be made admin (404)', async () => {
    const h = (await as(asha).post('/chats/groups', { title: 'H', memberIds: [bina.id, carl.id] }).expect(201)).body.id;
    await as(carl).del(`/chats/${h}/members/${carl.id}`).expect(204);
    await setRole(asha, h, carl.id, 'admin').expect(404);
  });

  // ─── Member relations in GET /chats/{id} ────────────────────────────────

  it('step 4: every member carries relation, directChatId and About', async () => {
    const forAsha = await members(asha, g);
    const byId = new Map(forAsha.map((m) => [m.id, m]));
    expect(byId.get(asha.id)).toMatchObject({ relation: 'self', directChatId: null });
    expect(byId.get(bina.id)).toMatchObject({ relation: 'family', directChatId: ab, about: 'Busy' });
    expect(byId.get(carl.id)).toMatchObject({ relation: 'family', directChatId: null, about: 'At the gym' });

    // Bina and Carl share only the group: no relation, no direct chat yet.
    expect(await member(bina, g, carl.id)).toMatchObject({ relation: 'none', directChatId: null, about: 'At the gym' });
  });

  it('a chat request shows as requested on one side and incoming on the other', async () => {
    await as(bina).post('/chat-requests', { userId: carl.id }).expect(201);
    expect((await member(bina, g, carl.id)).relation).toBe('requested');
    expect((await member(carl, g, bina.id)).relation).toBe('incoming');
  });

  // ─── GET /users/{id}/profile ────────────────────────────────────────────

  it('step 5: a group co-member with no direct chat has a profile; a stranger is 404', async () => {
    const res = await as(bina).get(`/users/${carl.id}/profile`).expect(200);
    expect(res.body).toMatchObject({
      id: carl.id,
      name: 'Carl',
      about: 'At the gym',
      relation: 'requested',
      directChatId: null,
      deleted: false,
      blocked: { byMe: false, byThem: false },
    });
    expect(res.body.username).toEqual(expect.any(String));
    expect(res.body.groupsInCommon).toEqual([{ id: g, title: 'G', avatarUrl: null, memberCount: 3 }]);
    // Never email or phone.
    expect(res.body).not.toHaveProperty('email');
    expect(res.body).not.toHaveProperty('phone');

    const family = await as(asha).get(`/users/${bina.id}/profile`).expect(200);
    expect(family.body).toMatchObject({ relation: 'family', directChatId: ab });

    await as(bina).get(`/users/${xena.id}/profile`).expect(404);
    await as(xena).get(`/users/${bina.id}/profile`).expect(404);
    await as(bina).get(`/users/${randomUUID()}/profile`).expect(404);
    await as(bina).get(`/users/${bina.id}/profile`).expect(404);
    await as(bina).get('/users/not-a-uuid/profile').expect(400);
  });

  it('step 6: a block either way hides photo, About and groups, and the relation is none', async () => {
    await as(carl).post(`/users/${bina.id}/block`).expect(204);

    const blockedByThem = await as(bina).get(`/users/${carl.id}/profile`).expect(200);
    expect(blockedByThem.body).toMatchObject({
      name: 'Carl', avatarUrl: null, about: null, relation: 'none', groupsInCommon: [],
      blocked: { byMe: false, byThem: true },
    });

    const blockedByMe = await as(carl).get(`/users/${bina.id}/profile`).expect(200);
    expect(blockedByMe.body).toMatchObject({
      avatarUrl: null, about: null, relation: 'none', groupsInCommon: [],
      blocked: { byMe: true, byThem: false },
    });

    expect(await member(bina, g, carl.id)).toMatchObject({ relation: 'none', about: null });
    expect(await member(carl, g, bina.id)).toMatchObject({ relation: 'none', about: null });
    // Asha is unaffected.
    expect(await member(asha, g, carl.id)).toMatchObject({ relation: 'family', about: 'At the gym' });

    await as(carl).del(`/users/${bina.id}/block`).expect(204);
    expect((await as(bina).get(`/users/${carl.id}/profile`).expect(200)).body.about).toBe('At the gym');
  });

  it('once they no longer share a live group, the profile is 404', async () => {
    await as(carl).del(`/chats/${g}/members/${carl.id}`).expect(204);
    // A pending request does not open a profile.
    await as(bina).get(`/users/${carl.id}/profile`).expect(404);
    // Family still can.
    await as(asha).get(`/users/${carl.id}/profile`).expect(200);
  });
});
