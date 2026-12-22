import { UnauthorizedException, type INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Notification } from 'pg';
import request from 'supertest';
import { WebSocket } from 'ws';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { LiveKitService, type LiveKitEvent } from '../src/calls/livekit.service.js';
import { ChatEvents } from '../src/chats/chat-events.js';
import { CHAT_WS_PATH } from '../src/chats/chat.gateway.js';
import { DbService } from '../src/db/db.service.js';
import type { StorageService } from '../src/storage/storage.service.js';
import { CallMissedPushHandler, CallRingPushHandler } from '../src/worker/call-push.handler.js';
import { CallTimeoutHandler } from '../src/worker/call-timeout.handler.js';
import type { ClaimedJob } from '../src/worker/job-queue.service.js';
import { JobWaker, JOBS_CHANNEL } from '../src/worker/job-waker.js';
import type { DataPush, PushMessage, PushService } from '../src/worker/push/push.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-49: call.* WebSocket events and the high-priority ringing push.
 * LiveKit, Firebase and storage are stood in for; everything else is real.
 *
 *   Asha, Bina, Carl, Dev share Asha's vault (anyone may call anyone).
 *   Group G: Asha, Bina, Carl, Dev. Dev blocks Asha after the group exists.
 *   Asha's account has a phone number, which must never reach anyone.
 */

class FakeLiveKit {
  readonly configured = true;
  readonly serverUrl = 'wss://mm.livekit.test';
  readonly closed: string[] = [];
  assertConfigured() {}
  async token(room: string, identity: string) {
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
  async removeParticipant() {}
}

/** Records what would go to Firebase / APNs. */
class FakePush {
  readonly data: { userId: string; push: DataPush }[] = [];
  readonly notices: { userId: string; message: PushMessage }[] = [];
  async sendDataToUser(userId: string, push: DataPush) {
    this.data.push({ userId, push });
    return { sent: 1, dead: 0, failed: 0, skipped: 0 };
  }
  async sendToUser(userId: string, message: PushMessage) {
    this.notices.push({ userId, message });
    return { sent: 1, dead: 0, failed: 0, skipped: 0 };
  }
  clear() {
    this.data.length = 0;
    this.notices.length = 0;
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
  /** Nothing matching arrives in a short while. */
  async none(match: (f: Frame) => boolean, waitMs = 300) {
    await new Promise((r) => setTimeout(r, waitMs));
    expect(this.frames.filter(match)).toEqual([]);
  }
  close() {
    this.ws.close();
  }
}

describe('Call events and ringing push (Backend-49)', () => {
  let app: INestApplication;
  let harness: Harness;
  let base: string;
  let timeout: CallTimeoutHandler;
  let ringPush: CallRingPushHandler;
  let missedPush: CallMissedPushHandler;
  const livekit = new FakeLiveKit();
  const push = new FakePush();
  const phones: Phone[] = [];

  const CODE = '424242';
  const PHONE = '+919876543210';
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const http = () => request(app.getHttpServer());
  const as = (u: User) => ({
    get: (p: string) => http().get(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
    post: (p: string, body: object = {}) =>
      http().post(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    patch: (p: string, body: object) =>
      http().patch(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
  });

  let asha: User, bina: User, carl: User, dev: User;
  let ab: string, g: string;
  let ashaPhone: Phone, binaPhone: Phone, binaTablet: Phone, carlPhone: Phone, devPhone: Phone;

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

  const open = async (u: User) => {
    const p = await Phone.open(base, u.token);
    phones.push(p);
    await p.next((f) => f.type === 'hello');
    return p;
  };

  const job = (kind: string, payload: Record<string, unknown>) =>
    ({ id: randomUUID(), kind, payload, attempts: 1, runAt: new Date() }) as unknown as ClaimedJob;

  /** The jobs a call queued, oldest first. */
  const jobs = async (kind: string, callId: string) =>
    (await q(
      `SELECT payload, run_at <= now() AS due FROM scheduled_jobs WHERE kind = $1 AND payload->>'callId' = $2 ORDER BY created_at`,
      [kind, callId],
    )).rows as { payload: { callId: string; userIds?: string[] }; due: boolean }[];

  /** What the worker does with the call's queued push jobs. */
  const runPushJobs = async (callId: string) => {
    for (const j of await jobs('call_ring_push', callId)) await ringPush.handle(job('call_ring_push', j.payload));
    for (const j of await jobs('call_missed_push', callId)) await missedPush.handle(job('call_missed_push', j.payload));
  };

  const start = async (u: User, chatId: string, type = 'video') =>
    (await as(u).post(`/chats/${chatId}/calls`, { type }).expect(201)).body.call.id as string;

  const isCall = (type: string, callId: string) => (f: Frame) => f.type === type && f.callId === callId;
  const isParticipant = (callId: string, userId: string, state: string) => (f: Frame) =>
    f.type === 'call.participant' && f.callId === callId && f.userId === userId && f.state === state;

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
    await app.listen(0, '127.0.0.1');
    base = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    // The worker's handlers on the test database; events go through this app's
    // ChatEvents (in production: the same Redis channel).
    const db = app.get(DbService);
    const storage = { presignDownload: async (key: string) => ({ url: `https://signed/${key}`, expiresInSeconds: 300 }) };
    timeout = new CallTimeoutHandler(db, livekit as unknown as LiveKitService, app.get(ChatEvents, { strict: false }));
    ringPush = new CallRingPushHandler(db, push as unknown as PushService, storage as unknown as StorageService);
    missedPush = new CallMissedPushHandler(db, push as unknown as PushService);

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    carl = await signUp('carl@example.com', 'Carl');
    dev = await signUp('dev@example.com', 'Dev');
    await q(`UPDATE users SET phone = $2 WHERE id = $1`, [asha.id, PHONE]);
    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, 'Family') RETURNING id`,
      [asha.id],
    );
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0].id, asha.id]);
    for (const o of [bina, carl, dev]) {
      await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'contributor')`, [rows[0].id, o.id]);
    }

    ab = (await as(asha).post('/chats/direct', { userId: bina.id }).expect(200)).body.chat.id;
    g = (await as(asha).post('/chats/groups', { title: 'Cousins', memberIds: [bina.id, carl.id, dev.id] }).expect(201))
      .body.id;
    await as(dev).post(`/users/${asha.id}/block`).expect(204);

    ashaPhone = await open(asha);
    binaPhone = await open(bina);
    binaTablet = await open(bina);
    carlPhone = await open(carl);
    devPhone = await open(dev);
  }, 120_000);

  afterAll(async () => {
    for (const p of phones) p.close();
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  beforeEach(() => push.clear());

  // ─── Step 1: the phone rings ────────────────────────────────────────────

  it('step 1: a call wakes the worker at once (NOTIFY mm_jobs) and queues a ring push due now', async () => {
    const waker = new JobWaker(harness.ownerPool);
    let woke = 0;
    waker.onWake(() => woke++);
    await waker.listen();

    const listener = await harness.ownerPool.connect();
    const heard: string[] = [];
    listener.on('notification', (n: Notification) => {
      if (n.channel === JOBS_CHANNEL) heard.push(n.payload ?? '');
    });
    await listener.query(`LISTEN ${JOBS_CHANNEL}`);
    try {
      const t0 = Date.now();
      const id = await start(asha, ab);
      const until = Date.now() + 2_000;
      while (!heard.includes('call_ring_push') && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
      expect(heard).toContain('call_ring_push');
      expect(woke).toBeGreaterThan(0);
      expect(Date.now() - t0).toBeLessThan(2_000);

      const ring = await jobs('call_ring_push', id);
      expect(ring).toHaveLength(1);
      expect(ring[0]!.due).toBe(true);
      await as(asha).post(`/calls/${id}/end`).expect(204);
    } finally {
      await listener.query(`UNLISTEN ${JOBS_CHANNEL}`);
      listener.release();
      await waker.onModuleDestroy();
    }
  });

  let rung: string;

  it('step 1: Bina (every device) gets call.ringing with the caller and type; Asha does not', async () => {
    rung = await start(asha, ab);
    for (const p of [binaPhone, binaTablet]) {
      const f = await p.next(isCall('call.ringing', rung));
      expect(f).toMatchObject({
        chatId: ab,
        callType: 'video',
        caller: { id: asha.id, name: 'Asha', avatarUrl: null },
        call: { id: rung, status: 'ringing' },
      });
      expect(JSON.stringify(f)).not.toContain(PHONE);
      expect(f).not.toHaveProperty('userIds');
    }
    await ashaPhone.none(isCall('call.ringing', rung));
  });

  it('step 1: the ringing push is an FCM data message, high priority, 45 s, with no phone number', async () => {
    await runPushJobs(rung);
    expect(push.notices).toEqual([]);
    expect(push.data).toHaveLength(1);
    const { userId, push: p } = push.data[0]!;
    expect(userId).toBe(bina.id);
    expect(p.ttlSeconds).toBe(45);
    expect(p.data).toMatchObject({ kind: 'call', callId: rung, chatId: ab, chatKind: 'direct', type: 'video' });
    expect(JSON.parse(p.data.caller!)).toEqual({ id: asha.id, name: 'Asha', avatarUrl: null });
    expect(JSON.stringify(p)).not.toContain(PHONE);
  });

  // ─── Step 2: cancelled before an answer ─────────────────────────────────

  it('step 2: Asha hangs up first → call.ended (cancelled) on every phone, so the ringing stops', async () => {
    await as(asha).post(`/calls/${rung}/end`).expect(204);
    for (const p of [ashaPhone, binaPhone, binaTablet]) {
      expect(await p.next(isCall('call.ended', rung))).toMatchObject({ chatId: ab, endReason: 'cancelled' });
    }
  });

  it('step 2: ... and Bina gets the "stop ringing" data push and "Missed video call from Asha"', async () => {
    const missed = await jobs('call_missed_push', rung);
    expect(missed).toHaveLength(1);
    expect(missed[0]!.payload.userIds).toEqual([bina.id]);
    await missedPush.handle(job('call_missed_push', missed[0]!.payload));

    expect(push.data).toEqual([
      { userId: bina.id, push: { data: { kind: 'call.ended', callId: rung, chatId: ab, endReason: 'cancelled' }, ttlSeconds: 45 } },
    ]);
    expect(push.notices).toHaveLength(1);
    expect(push.notices[0]).toMatchObject({
      userId: bina.id,
      message: { title: 'Asha', body: 'Missed video call from Asha', link: `mm://chats/${ab}`, collapseKey: `call-${rung}` },
    });
  });

  it('a push job that runs after the call stopped ringing wakes nobody', async () => {
    await ringPush.handle(job('call_ring_push', { callId: rung }));
    expect(push.data).toEqual([]);
  });

  // ─── Step 3: muted ──────────────────────────────────────────────────────

  it('step 3: Bina muted the chat → no missed-call notification, the chat line still appears', async () => {
    await as(bina).patch(`/chats/${ab}/mute`, { until: 'always' }).expect(200);
    const id = await start(asha, ab, 'voice');
    await binaPhone.next(isCall('call.ringing', id));

    // Muting does not stop the phone ringing: the ring push still goes.
    await runPushJobs(id);
    expect(push.data.map((d) => d.push.data.kind)).toEqual(['call']);

    // 45 s on, nobody answered.
    await timeout.handle(job('call_timeout', { callId: id }));
    for (const p of [ashaPhone, binaPhone]) {
      expect(await p.next(isCall('call.ended', id))).toMatchObject({ endReason: 'missed' });
    }
    expect(await binaPhone.next((f) => f.type === 'chat.updated' && f.chatId === ab)).toBeDefined();

    push.clear();
    for (const j of await jobs('call_missed_push', id)) await missedPush.handle(job('call_missed_push', j.payload));
    expect(push.data.map((d) => d.push.data)).toEqual([{ kind: 'call.ended', callId: id, chatId: ab, endReason: 'missed' }]);
    expect(push.notices).toEqual([]);

    const items = (await as(bina).get(`/chats/${ab}/messages?limit=50`).expect(200)).body.items as { kind: string; text: string }[];
    expect(items.filter((m) => m.kind === 'system').map((m) => m.text)).toContain('Missed voice call');

    await as(bina).patch(`/chats/${ab}/mute`, { until: null }).expect(200);
  });

  // ─── Answer, decline ────────────────────────────────────────────────────

  it('Bina answers: call.accepted to Asha and to Bina\'s other device; hanging up later is completed, no missed push', async () => {
    const id = await start(asha, ab);
    await binaTablet.next(isCall('call.ringing', id));
    await as(bina).post(`/calls/${id}/accept`).expect(200);
    for (const p of [ashaPhone, binaPhone, binaTablet]) {
      expect(await p.next(isCall('call.accepted', id))).toMatchObject({ chatId: ab, userId: bina.id });
    }
    // A direct call: no participant frames.
    await ashaPhone.none(isCall('call.participant', id));

    await as(bina).post(`/calls/${id}/end`).expect(204);
    for (const p of [ashaPhone, binaPhone]) {
      expect(await p.next(isCall('call.ended', id))).toMatchObject({ endReason: 'completed' });
    }
    expect(await jobs('call_missed_push', id)).toEqual([]);
  });

  it('Bina declines: call.declined, then call.ended (declined); no missed push for a call she turned down', async () => {
    const id = await start(asha, ab);
    await binaPhone.next(isCall('call.ringing', id));
    await as(bina).post(`/calls/${id}/decline`).expect(204);
    for (const p of [ashaPhone, binaTablet]) {
      expect(await p.next(isCall('call.declined', id))).toMatchObject({ userId: bina.id });
      expect(await p.next(isCall('call.ended', id))).toMatchObject({ endReason: 'declined' });
    }
    expect(await jobs('call_missed_push', id)).toEqual([]);

    // Declining again changes nothing and says nothing.
    await as(bina).post(`/calls/${id}/decline`).expect(204);
    await ashaPhone.none(isCall('call.declined', id));
  });

  // ─── Groups and blocks ──────────────────────────────────────────────────

  let group: string;

  it('a group call rings Bina and Carl, never Dev, who blocked Asha (no frame, no push, not in the call)', async () => {
    group = await start(asha, g);
    await binaPhone.next(isCall('call.ringing', group));
    const f = await carlPhone.next(isCall('call.ringing', group));
    const call = f.call as { participants: { userId: string }[] };
    expect(call.participants.map((p) => p.userId).sort()).toEqual([asha.id, bina.id, carl.id].sort());
    await devPhone.none(isCall('call.ringing', group));

    await runPushJobs(group);
    expect(push.data.map((d) => d.userId).sort()).toEqual([bina.id, carl.id].sort());
    expect(push.data[0]!.push.data).toMatchObject({ chatKind: 'group', chatTitle: 'Cousins' });
  });

  it('group: Bina joins → call.accepted and call.participant joined to everyone in the call', async () => {
    await as(bina).post(`/calls/${group}/accept`).expect(200);
    for (const p of [ashaPhone, carlPhone, binaTablet]) {
      expect(await p.next(isCall('call.accepted', group))).toMatchObject({ userId: bina.id });
      expect(await p.next(isParticipant(group, bina.id, 'joined'))).toBeDefined();
    }
    await devPhone.none((f) => f.callId === group);
  });

  it('group: 45 s on, Carl missed it → call.participant missed; the call goes on; Carl gets the missed push', async () => {
    await timeout.handle(job('call_timeout', { callId: group }));
    for (const p of [ashaPhone, binaPhone, carlPhone]) {
      expect(await p.next(isParticipant(group, carl.id, 'missed'))).toBeDefined();
    }
    await ashaPhone.none(isCall('call.ended', group));

    const missed = await jobs('call_missed_push', group);
    expect(missed.map((j) => j.payload.userIds)).toEqual([[carl.id]]);
    await missedPush.handle(job('call_missed_push', missed[0]!.payload));
    expect(push.notices).toHaveLength(1);
    expect(push.notices[0]).toMatchObject({
      userId: carl.id,
      message: { title: 'Cousins', body: 'Missed video call from Asha' },
    });
  });

  it('group: LiveKit says Bina dropped → call.participant left; the last one out → call.ended (webhook)', async () => {
    const room = `call_${group}`;
    const hook = (event: string, identity: string) =>
      http()
        .post('/api/v1/webhooks/livekit')
        .set('Content-Type', 'application/webhook+json')
        .set('Authorization', 'good-signature')
        .send(JSON.stringify({ id: randomUUID(), createdAt: '1', event, room: { name: room }, participant: { identity } }))
        .expect(200);

    await hook('participant_left', bina.id);
    for (const p of [ashaPhone, carlPhone]) {
      expect(await p.next(isParticipant(group, bina.id, 'left'))).toBeDefined();
    }
    // The same event again changes nothing and says nothing.
    await hook('participant_left', bina.id);
    await ashaPhone.none(isParticipant(group, bina.id, 'left'));

    await hook('participant_left', asha.id);
    for (const p of [ashaPhone, binaPhone, carlPhone]) {
      expect(await p.next(isCall('call.ended', group))).toMatchObject({ endReason: 'completed' });
    }
    expect(livekit.closed).toContain(room);
    await devPhone.none((f) => f.callId === group);
  });

  it('a block made while it rings: the ring push skips that person', async () => {
    const id = await start(asha, g, 'voice');
    await carlPhone.next(isCall('call.ringing', id));
    await as(carl).post(`/users/${asha.id}/block`).expect(204);
    await runPushJobs(id);
    expect(push.data.map((d) => d.userId)).toEqual([bina.id]);
    await as(asha).post(`/calls/${id}/end`).expect(204);

    // ... and the missed-call push too.
    push.clear();
    await runPushJobs(id);
    expect(push.notices.map((n) => n.userId)).toEqual([bina.id]);
    expect(push.data.map((d) => d.userId)).not.toContain(carl.id);
  });
});
