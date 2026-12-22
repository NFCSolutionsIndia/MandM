import { UnauthorizedException, type INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { LiveKitService, type LiveKitEvent } from '../src/calls/livekit.service.js';
import { ChatEvents } from '../src/chats/chat-events.js';
import { DbService } from '../src/db/db.service.js';
import { CallTimeoutHandler } from '../src/worker/call-timeout.handler.js';
import type { ClaimedJob } from '../src/worker/job-queue.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-48: voice and video calls (D-23), LiveKit mocked.
 *
 *   Asha, Bina, Carl and seven more share Asha's vault (anyone may call anyone).
 *   Dev shares a vault with Asha and has blocked her.
 *   Eve shares a vault with Asha; her account gets deleted.
 *   Xena shares nothing with anyone.
 *   Groups: G3 (Asha, Bina, Carl); G10 (Asha, Bina, Carl and seven more).
 */

/** Signs nothing: a token names its room and identity so the tests can read them. */
class FakeLiveKit {
  readonly configured = true;
  readonly serverUrl = 'wss://mm.livekit.test';
  readonly closed: string[] = [];
  readonly removed: string[] = [];
  readonly issued: { room: string; identity: string }[] = [];
  assertConfigured() {}
  async token(room: string, identity: string) {
    this.issued.push({ room, identity });
    return `lk:${room}:${identity}`;
  }
  async receive(body: string, authorization: string | undefined): Promise<LiveKitEvent> {
    if (authorization !== 'good-signature') throw new UnauthorizedException('Invalid webhook signature');
    const e = JSON.parse(body) as { event: string; room?: { name: string }; participant?: { identity: string } };
    return { event: e.event, room: e.room?.name ?? null, identity: e.participant?.identity ?? null };
  }
  async closeRoom(room: string) {
    this.closed.push(room);
  }
  async removeParticipant(room: string, identity: string) {
    this.removed.push(`${room}:${identity}`);
  }
}

type User = { token: string; id: string };
type Call = {
  id: string; chatId: string; type: string; status: string; endReason: string | null; startedBy: string;
  roomName: string; participants: { userId: string; state: string }[];
};
type HistoryItem = {
  id: string; chatId: string; type: string; direction: string; status: string; durationSec: number | null;
  peers: { id: string; name: string | null }[];
};

describe('Calls (Backend-48)', () => {
  let app: INestApplication;
  let harness: Harness;
  let timeout: CallTimeoutHandler;
  const livekit = new FakeLiveKit();

  const CODE = '424242';
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const http = () => request(app.getHttpServer());
  const as = (u: User) => ({
    get: (p: string) => http().get(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
    post: (p: string, body: object = {}) =>
      http().post(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
  });

  let asha: User, bina: User, carl: User, dev: User, eve: User, xena: User;
  const more: User[] = [];
  let ab: string, ac: string, bc: string, ad: string, ae: string;
  let g3: string, g10: string;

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

  const direct = async (a: User, b: User) =>
    (await as(a).post('/chats/direct', { userId: b.id }).expect(200)).body.chat.id as string;

  const call = (u: User, chatId: string, type = 'video') => as(u).post(`/chats/${chatId}/calls`, { type });
  const accept = (u: User, id: string) => as(u).post(`/calls/${id}/accept`);
  const end = (u: User, id: string) => as(u).post(`/calls/${id}/end`);
  const decline = (u: User, id: string) => as(u).post(`/calls/${id}/decline`);

  /** The call lines in a chat, as this person reads them. */
  const lines = async (u: User, chatId: string) =>
    ((await as(u).get(`/chats/${chatId}/messages?limit=100`).expect(200)).body.items as {
      kind: string; text: string;
    }[])
      .filter((m) => m.kind === 'system')
      .map((m) => m.text);

  const history = async (u: User, query = 'limit=100') =>
    (await as(u).get(`/calls?${query}`).expect(200)).body as { items: HistoryItem[]; nextCursor: string | null };
  const inHistory = async (u: User, id: string) => {
    const item = (await history(u)).items.find((i) => i.id === id);
    expect(item).toBeDefined();
    return item!;
  };

  const callRow = async (id: string) =>
    (await q(`SELECT status, end_reason, answered_at, ended_at FROM calls WHERE id = $1`, [id])).rows[0];
  const lineCount = async (chatId: string) =>
    Number((await q(`SELECT count(*) FROM messages WHERE conversation_id = $1 AND meta->>'action' = 'call'`, [chatId]))
      .rows[0].count);

  /** What the worker does 45 s after a call started. */
  const ringOut = (id: string) =>
    timeout.handle({ id: randomUUID(), kind: 'call_timeout', payload: { callId: id }, attempts: 1, runAt: new Date() } as ClaimedJob);

  const webhook = (event: object, signature = 'good-signature') =>
    http()
      .post('/api/v1/webhooks/livekit')
      .set('Content-Type', 'application/webhook+json')
      .set('Authorization', signature)
      .send(JSON.stringify({ id: randomUUID(), createdAt: '1', ...event }));

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    delete process.env.REDIS_URL;
    harness = await connect();
    await resetDatabase(harness.ownerPool);

    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LiveKitService)
      .useValue(livekit)
      .compile();
    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    // The worker's handler, on the test database's own connection (as the statuses suite does).
    timeout = new CallTimeoutHandler(app.get(DbService), livekit as unknown as LiveKitService, app.get(ChatEvents, { strict: false }));

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    carl = await signUp('carl@example.com', 'Carl');
    dev = await signUp('dev@example.com', 'Dev');
    eve = await signUp('eve@example.com', 'Eve');
    xena = await signUp('xena@example.com', 'Xena');
    for (let i = 1; i <= 7; i++) more.push(await signUp(`m${i}@example.com`, `Member ${i}`));
    await vault(asha, bina, carl, ...more);
    await vault(asha, dev);
    await vault(asha, eve);
    await vault(xena);

    ab = await direct(asha, bina);
    ac = await direct(asha, carl);
    bc = await direct(bina, carl);
    ad = await direct(asha, dev);
    ae = await direct(asha, eve);
    g3 = (await as(asha).post('/chats/groups', { title: 'G3', memberIds: [bina.id, carl.id] }).expect(201)).body.id;
    g10 = (await as(asha)
      .post('/chats/groups', { title: 'G10', memberIds: [bina.id, carl.id, ...more.map((m) => m.id)] })
      .expect(201)).body.id;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── Answered ───────────────────────────────────────────────────────────

  let answered: string;

  it('step 1: Asha starts a video call (201, token for her room); Bina accepts and gets hers', async () => {
    const res = await call(asha, ab).expect(201);
    const c = res.body.call as Call;
    answered = c.id;
    expect(c).toMatchObject({ chatId: ab, type: 'video', status: 'ringing', startedBy: asha.id, roomName: `call_${c.id}` });
    expect(c.participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: asha.id, state: 'joined' }),
        expect.objectContaining({ userId: bina.id, state: 'ringing' }),
      ]),
    );
    expect(res.body).toMatchObject({ token: `lk:call_${c.id}:${asha.id}`, url: 'wss://mm.livekit.test' });

    // The ring timeout is queued 45 s ahead.
    const job = await q(
      `SELECT extract(epoch FROM run_at - now()) AS secs FROM scheduled_jobs
        WHERE kind = 'call_timeout' AND payload->>'callId' = $1`,
      [c.id],
    );
    expect(Number(job.rows[0].secs)).toBeGreaterThan(40);
    expect(Number(job.rows[0].secs)).toBeLessThanOrEqual(45);

    const accepted = await accept(bina, c.id).expect(200);
    expect(accepted.body.token).toBe(`lk:call_${c.id}:${bina.id}`);
    expect(accepted.body.call.status).toBe('ongoing');
  });

  it('tokens are never issued to non-members: 404 for accept, token, decline, end', async () => {
    const before = livekit.issued.length;
    await accept(carl, answered).expect(404);
    await as(carl).post(`/calls/${answered}/token`).expect(404);
    await decline(xena, answered).expect(404);
    await end(xena, answered).expect(404);
    await accept(carl, randomUUID()).expect(404);
    await call(xena, ab).expect(404);
    expect(livekit.issued.length).toBe(before);
  });

  it('POST /calls/{id}/token refreshes the token for someone in the call', async () => {
    const res = await as(bina).post(`/calls/${answered}/token`).expect(200);
    expect(res.body).toEqual({ token: `lk:call_${answered}:${bina.id}`, url: 'wss://mm.livekit.test' });
  });

  it('a second call in the same direct chat while one is going on: 409 busy', async () => {
    const res = await call(bina, ab, 'voice').expect(409);
    expect(res.body.code).toBe('busy');
  });

  it('step 2: Asha ends it: one chat line with the duration; both list it as answered', async () => {
    await q(`UPDATE calls SET answered_at = now() - interval '12 minutes 4 seconds' WHERE id = $1`, [answered]);
    await end(asha, answered).expect(204);
    expect(await callRow(answered)).toMatchObject({ status: 'ended', end_reason: 'completed' });
    expect(livekit.closed).toContain(`call_${answered}`);

    expect(await lines(asha, ab)).toContain('Video call · 12:04');
    expect(await lines(bina, ab)).toContain('Video call · 12:04');
    expect(await lineCount(ab)).toBe(1);

    expect(await inHistory(asha, answered)).toMatchObject({
      chatId: ab, type: 'video', direction: 'outgoing', status: 'answered', durationSec: 724,
      peers: [expect.objectContaining({ id: bina.id, name: 'Bina' })],
    });
    expect(await inHistory(bina, answered)).toMatchObject({
      direction: 'incoming', status: 'answered', durationSec: 724,
      peers: [expect.objectContaining({ id: asha.id, name: 'Asha' })],
    });
  });

  it('after the end: ending again is a no-op; accept and token are 409 call_ended', async () => {
    await end(bina, answered).expect(204);
    expect(await lineCount(ab)).toBe(1);
    expect((await accept(bina, answered).expect(409)).body.code).toBe('call_ended');
    expect((await as(asha).post(`/calls/${answered}/token`).expect(409)).body.code).toBe('call_ended');
  });

  // ─── Missed ─────────────────────────────────────────────────────────────

  it('step 3: nobody answers within 45 s: missed, with "Missed video call" for Carl', async () => {
    const c = (await call(asha, ac).expect(201)).body.call as Call;
    await ringOut(c.id);
    expect(await callRow(c.id)).toMatchObject({ status: 'ended', end_reason: 'missed' });
    expect(livekit.closed).toContain(`call_${c.id}`);

    expect(await lines(carl, ac)).toContain('Missed video call');
    expect(await lines(asha, ac)).toContain('Video call · No answer');
    expect(await inHistory(asha, c.id)).toMatchObject({ direction: 'outgoing', status: 'missed', durationSec: null });
    expect(await inHistory(carl, c.id)).toMatchObject({ direction: 'incoming', status: 'missed' });

    // A late or repeated job changes nothing.
    await ringOut(c.id);
    expect(await lineCount(ac)).toBe(1);
  });

  // ─── Busy ───────────────────────────────────────────────────────────────

  it('step 4: Bina calls Asha while Asha is in a call with Carl: 409 busy', async () => {
    const c = (await call(asha, ac, 'voice').expect(201)).body.call as Call;
    await accept(carl, c.id).expect(200);

    const busy = await call(bina, ab, 'voice').expect(409);
    expect(busy.body).toMatchObject({ code: 'busy', message: 'busy' });
    // Asha herself cannot start another call while in one.
    expect((await call(asha, ab, 'voice').expect(409)).body.code).toBe('busy');

    await end(carl, c.id).expect(204);
    expect(await callRow(c.id)).toMatchObject({ end_reason: 'completed' });
  });

  it('someone already ringing is busy too', async () => {
    const c = (await call(asha, ac, 'voice').expect(201)).body.call as Call;
    expect((await call(bina, bc, 'voice').expect(409)).body.code).toBe('busy');
    await end(asha, c.id).expect(204);
  });

  // ─── Who may call ───────────────────────────────────────────────────────

  it('step 5: Dev blocked Asha: a call either way is 403 chat_blocked', async () => {
    await as(dev).post(`/users/${asha.id}/block`).expect(204);
    const res = await call(asha, ad).expect(403);
    expect(res.body.code).toBe('chat_blocked');
    expect((await call(dev, ad).expect(403)).body.code).toBe('chat_blocked');
  });

  it('a deleted account cannot be called (403); type must be voice or video (400)', async () => {
    await q(`UPDATE users SET deleted_at = now() WHERE id = $1`, [eve.id]);
    await call(asha, ae).expect(403);
    await call(asha, ab, 'chat').expect(400);
    await as(asha).post(`/chats/${ab}/calls`, {}).expect(400);
  });

  // ─── Declined and cancelled ─────────────────────────────────────────────

  it('Bina declines: the call ends as declined for both', async () => {
    const c = (await call(asha, ab, 'voice').expect(201)).body.call as Call;
    await decline(bina, c.id).expect(204);
    expect(await callRow(c.id)).toMatchObject({ status: 'ended', end_reason: 'declined' });
    expect(livekit.closed).toContain(`call_${c.id}`);
    expect(await lines(asha, ab)).toContain('Voice call · Declined');
    expect(await lines(bina, ab)).toContain('Declined voice call');
    expect(await inHistory(asha, c.id)).toMatchObject({ direction: 'outgoing', status: 'declined' });
    expect(await inHistory(bina, c.id)).toMatchObject({ direction: 'incoming', status: 'declined' });
    // Declining again, or by the caller, changes nothing.
    await decline(bina, c.id).expect(204);
    await decline(asha, c.id).expect(204);
  });

  it('hanging up a ringing direct call from the receiving end also declines it', async () => {
    const c = (await call(asha, ab, 'voice').expect(201)).body.call as Call;
    await end(bina, c.id).expect(204);
    expect(await callRow(c.id)).toMatchObject({ end_reason: 'declined' });
  });

  it('Asha hangs up before Bina answers: cancelled for Asha, missed for Bina', async () => {
    const c = (await call(asha, ab).expect(201)).body.call as Call;
    await end(asha, c.id).expect(204);
    expect(await callRow(c.id)).toMatchObject({ end_reason: 'cancelled' });
    expect(await lines(asha, ab)).toContain('Cancelled video call');
    expect(await lines(bina, ab)).toContain('Missed video call');
    expect(await inHistory(asha, c.id)).toMatchObject({ status: 'cancelled' });
    expect(await inHistory(bina, c.id)).toMatchObject({ status: 'missed' });
  });

  // ─── Groups ─────────────────────────────────────────────────────────────

  it('a group call in progress: starting another joins it (200, same call)', async () => {
    const started = await call(asha, g3, 'voice').expect(201);
    const id = started.body.call.id as string;
    const joined = await call(bina, g3, 'video').expect(200);
    expect(joined.body.call).toMatchObject({ id, type: 'voice', status: 'ongoing' });
    expect(joined.body.token).toBe(`lk:call_${id}:${bina.id}`);

    // Bina leaves: the call goes on, and LiveKit is told to drop her.
    await end(bina, id).expect(204);
    expect(await callRow(id)).toMatchObject({ status: 'ongoing' });
    expect(livekit.removed).toContain(`call_${id}:${bina.id}`);

    // She can come back with a new token (rejoin after a drop).
    await as(bina).post(`/calls/${id}/token`).expect(200);
    await end(bina, id).expect(204);

    // The last one out ends it; Carl, who never answered, missed it.
    await end(asha, id).expect(204);
    expect(await callRow(id)).toMatchObject({ status: 'ended', end_reason: 'completed' });
    expect(await inHistory(carl, id)).toMatchObject({ direction: 'incoming', status: 'missed' });
    expect(await inHistory(bina, id)).toMatchObject({ status: 'answered' });
    expect(await lines(carl, g3)).toEqual(expect.arrayContaining([expect.stringMatching(/^Voice call · \d+:\d\d$/)]));
  });

  it('everyone in a group says no: the call ends as declined', async () => {
    const id = (await call(asha, g3).expect(201)).body.call.id as string;
    await decline(bina, id).expect(204);
    expect(await callRow(id)).toMatchObject({ status: 'ringing' });
    await decline(carl, id).expect(204);
    expect(await callRow(id)).toMatchObject({ status: 'ended', end_reason: 'declined' });
  });

  it('step 6: a group of 10: the 9th person joining a video call gets 409 call is full', async () => {
    const id = (await call(asha, g10).expect(201)).body.call.id as string;
    // Asha plus seven: eight in the call.
    for (const u of [bina, ...more.slice(0, 6)]) await accept(u, id).expect(200);
    const full = await accept(carl, id).expect(409);
    expect(full.body).toMatchObject({ code: 'call_full', message: 'call is full' });
    expect((await call(more[6]!, g10).expect(409)).body.code).toBe('call_full');

    // Someone leaves; now there is room.
    await end(bina, id).expect(204);
    await accept(carl, id).expect(200);

    // 45 s on, the one still ringing missed it; the call goes on.
    await ringOut(id);
    expect(await callRow(id)).toMatchObject({ status: 'ongoing' });
    const m = await q(`SELECT state FROM call_participants WHERE call_id = $1 AND user_id = $2`, [id, more[6]!.id]);
    expect(m.rows[0].state).toBe('missed');

    for (const u of [asha, carl, ...more.slice(0, 6)]) await end(u, id).expect(204);
    expect(await callRow(id)).toMatchObject({ status: 'ended', end_reason: 'completed' });
  });

  // ─── LiveKit webhook ────────────────────────────────────────────────────

  it('the webhook needs LiveKit’s signature (401 otherwise)', async () => {
    await webhook({ event: 'room_finished', room: { name: 'call_x' } }, 'forged').expect(401);
    await http().post('/api/v1/webhooks/livekit').set('Content-Type', 'application/webhook+json').send('{}').expect(401);
    await webhook({ event: 'room_finished', room: { name: 'call_unknown' } }).expect(200);
    await webhook({ event: 'track_published', room: { name: 'call_unknown' } }).expect(200);
  });

  it('a phone dies mid-call: participant_left for both ends the call as answered', async () => {
    const id = (await call(asha, ab, 'voice').expect(201)).body.call.id as string;
    await accept(bina, id).expect(200);
    const room = { name: `call_${id}` };

    await webhook({ event: 'participant_left', room, participant: { identity: bina.id } }).expect(200);
    expect(await callRow(id)).toMatchObject({ status: 'ongoing' });
    // Bina's phone comes back: a fresh token, and LiveKit says she joined.
    await as(bina).post(`/calls/${id}/token`).expect(200);
    await webhook({ event: 'participant_joined', room, participant: { identity: bina.id } }).expect(200);

    await webhook({ event: 'participant_left', room, participant: { identity: bina.id } }).expect(200);
    await webhook({ event: 'participant_left', room, participant: { identity: asha.id } }).expect(200);
    expect(await callRow(id)).toMatchObject({ status: 'ended', end_reason: 'completed' });
    expect(await inHistory(bina, id)).toMatchObject({ status: 'answered' });
  });

  it('room_finished while still ringing: the call ends, and the chat line says missed', async () => {
    const id = (await call(asha, ab).expect(201)).body.call.id as string;
    await webhook({ event: 'room_finished', room: { name: `call_${id}` } }).expect(200);
    expect(await callRow(id)).toMatchObject({ status: 'ended', end_reason: 'failed' });
    expect(await inHistory(bina, id)).toMatchObject({ status: 'missed' });
    expect(await inHistory(asha, id)).toMatchObject({ status: 'cancelled' });
  });

  it('the webhook function refuses a signed-in request', async () => {
    const id = (await call(asha, ab).expect(201)).body.call.id as string;
    await expect(
      app.get(DbService).txAs(asha.id, (tx) =>
        tx.execute(sql`SELECT * FROM app_call_webhook(${`call_${id}`}, 'room_finished', NULL::uuid)`),
      ),
    ).rejects.toThrow();
    await end(asha, id).expect(204);
  });

  // ─── History ────────────────────────────────────────────────────────────

  it('GET /calls pages newest first; ongoing calls and other people’s calls are not in it', async () => {
    const all = (await history(asha)).items;
    expect(all.length).toBeGreaterThan(5);
    const times = all.map((i) => i.id);
    expect([...times].sort().reverse()).toEqual(times);

    const first = await history(asha, 'limit=2');
    expect(first.items.map((i) => i.id)).toEqual(times.slice(0, 2));
    const second = await history(asha, `limit=2&cursor=${first.nextCursor}`);
    expect(second.items.map((i) => i.id)).toEqual(times.slice(2, 4));

    expect((await history(xena)).items).toEqual([]);
    await as(asha).get('/calls?cursor=nonsense').expect(400);
  });
});
