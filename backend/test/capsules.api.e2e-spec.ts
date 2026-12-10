import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { generateSessionToken, hashToken } from '../src/auth/tokens.js';
import { StorageService } from '../src/storage/storage.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Signs into opaque URLs and remembers what each one points at.
 *
 * Opaque on purpose: a fake that put the key in the URL would make "no storage
 * key in the response" impossible to assert. The map is what stands in for
 * "opening the URL downloads the right file".
 */
class SigningStorage {
  readonly signed = new Map<string, { key: string; ttl: number | undefined }>();
  /** Keys an upload URL was signed for (BE-26), in order. */
  readonly uploads: string[] = [];
  readonly objects = new Map<string, { bytes: number; contentType: string }>();
  private n = 0;

  get configured() {
    return true;
  }

  async presignUpload(key: string, _contentType: string, _bytes: number) {
    this.uploads.push(key);
    return { url: `https://signed.test/put/${++this.n}?sig=x`, expiresInSeconds: 86_400 };
  }

  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { bytes: o.bytes, etag: 'etag123', contentType: o.contentType } : null;
  }

  /** Stands in for the browser PUTting the bytes. */
  put(key: string, bytes: number, contentType: string) {
    this.objects.set(key, { bytes, contentType });
  }

  async presignDownload(key: string, ttlSeconds?: number) {
    const url = `https://signed.test/o/${++this.n}?sig=x`;
    this.signed.set(url, { key, ttl: ttlSeconds });
    return { url, expiresInSeconds: ttlSeconds ?? 300 };
  }
}

/**
 * Capsules, through HTTP.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  The product's whole reason for existing is one path: seal it today, it
 *  arrives in twenty years, somebody who was not born yet reads it.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * These assert the refusals as hard as the successes. A capsule that silently
 * fails to seal correctly is not a bug anybody notices until the date arrives
 * and nothing happens — by which time the person who wrote it may be dead.
 */
describe('capsules API', () => {
  let app: INestApplication;
  let harness: Harness;
  let storage: SigningStorage;

  const SENDER = 'meera@example.com';
  const STRANGER = 'nobody@example.com';

  let token: string;
  let strangerToken: string;
  let vaultId: string;
  let strangerVaultId: string;
  let capsuleId: string;
  let accessToken: string;
  let memoryId: string;

  async function codeFor(email: string): Promise<string> {
    const { rows } = await harness.ownerPool.query<{ code_hash: string }>(
      `SELECT code_hash FROM email_otps
        WHERE email = $1 AND consumed_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
      [email],
    );
    if (!rows[0]) throw new Error(`no live code for ${email}`);

    for (let i = 0; i < 1_000_000; i++) {
      const candidate = String(i).padStart(6, '0');
      if (hashToken(candidate) === rows[0].code_hash) return candidate;
    }
    throw new Error('code not recoverable');
  }

  async function signIn(email: string): Promise<string> {
    await request(app.getHttpServer())
      .post('/api/v1/auth/request-code')
      .send({ email })
      .expect(202);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/verify')
      .send({ email, code: await codeFor(email) })
      .expect(200);

    return res.body.accessToken;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    harness = await connect();
    await resetDatabase(harness.ownerPool);

    storage = new SigningStorage();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    token = await signIn(SENDER);
    strangerToken = await signIn(STRANGER);

    const vault = await request(app.getHttpServer())
      .post('/api/v1/vaults')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Family', type: 'shared' })
      .expect(201);
    vaultId = vault.body.id;

    const other = await request(app.getHttpServer())
      .post('/api/v1/vaults')
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ name: 'Theirs', type: 'personal' })
      .expect(201);
    strangerVaultId = other.body.id;

    const memory = await request(app.getHttpServer())
      .post(`/api/v1/vaults/${vaultId}/memories`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'The day she was born',
        occurredAt: '2026-03-01T00:00:00Z',
        clientId: '11111111-1111-4111-8111-111111111111',
      })
      .expect(201);
    memoryId = memory.body.id;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  const future = () =>
    new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

  // ── creating ────────────────────────────────────────────────────────────

  it('creates a draft capsule', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/vaults/${vaultId}/capsules`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'For your eighteenth',
        note: 'You were asleep on my shoulder when I wrote this.',
        unlockKind: 'datetime',
        unlockAt: future(),
        unlockTimezone: 'Asia/Kolkata',
      })
      .expect(201);

    expect(res.body.state).toBe('draft');
    capsuleId = res.body.id;
  });

  it('refuses a datetime capsule with no unlock time', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/vaults/${vaultId}/capsules`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'When?', unlockKind: 'datetime' })
      .expect(400);
  });

  it('gives a stranger 404 for a vault that is not theirs', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/vaults/${strangerVaultId}/capsules`)
      .set('Authorization', `Bearer ${token}`)
      .send({ unlockKind: 'datetime', unlockAt: future() })
      .expect(404);
  });

  // ── sealing refusals ────────────────────────────────────────────────────

  it('refuses to seal a capsule with no recipients', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/capsules/${capsuleId}/seal`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    // The worker would otherwise discover this five days later, after
    // day-scale backoff, as a Sev-0.
    expect(res.body.message).toContain('recipient');
  });

  it('adds a recipient and hands the sender no credential', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/capsules/${capsuleId}/recipients`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Aarti', email: 'aarti@example.com' })
      .expect(201);

    // The link is minted by the worker at delivery. A sender holding one could
    // open the capsule first and become "the first opening".
    expect(res.body).toEqual({ id: expect.any(String) });

    // The stand-in for what the worker does at delivery (worker.e2e-spec proves
    // the worker itself): a fresh token, only its digest written. Minting it
    // now also lets the next tests show an early-held token opens nothing.
    accessToken = generateSessionToken();
    await harness.ownerPool.query(
      `UPDATE capsule_recipients SET access_token_hash = $2 WHERE id = $1`,
      [res.body.id, hashToken(accessToken)],
    );
  });

  it('never exposes the recipient’s token or its hash when reading the capsule', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/capsules/${capsuleId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const body = JSON.stringify(res.body);
    expect(body).not.toContain(accessToken);
    expect(body).not.toContain(hashToken(accessToken));
    expect(res.body.recipients).toHaveLength(1);
  });

  it('attaches a memory, idempotently', async () => {
    const first = await request(app.getHttpServer())
      .post(`/api/v1/capsules/${capsuleId}/memories`)
      .set('Authorization', `Bearer ${token}`)
      .send({ memoryIds: [memoryId] })
      .expect(201);
    expect(first.body).toEqual({ added: 1, total: 1 });

    const again = await request(app.getHttpServer())
      .post(`/api/v1/capsules/${capsuleId}/memories`)
      .set('Authorization', `Bearer ${token}`)
      .send({ memoryIds: [memoryId] })
      .expect(201);
    expect(again.body).toEqual({ added: 0, total: 1 });
  });

  it('refuses an unlock time in the past', async () => {
    const past = await request(app.getHttpServer())
      .post(`/api/v1/vaults/${vaultId}/capsules`)
      .set('Authorization', `Bearer ${token}`)
      .send({ unlockKind: 'datetime', unlockAt: '2020-01-01T00:00:00Z' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/capsules/${past.body.id}/recipients`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Someone', email: 'someone@example.com' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/capsules/${past.body.id}/seal`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
  });

  // ── sealing ─────────────────────────────────────────────────────────────

  it('seals the capsule AND schedules its delivery in one transaction', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/capsules/${capsuleId}/seal`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(res.body.state).toBe('sealed');
    expect(res.body.scheduled).toBe(true);

    // A capsule sealed without a job is a promise nothing will ever keep.
    const { rows } = await harness.ownerPool.query<{
      kind: string;
      state: string;
      run_at: Date;
      payload: { capsuleId: string };
    }>(
      `SELECT kind, state, run_at, payload FROM scheduled_jobs
        WHERE payload->>'capsuleId' = $1`,
      [capsuleId],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('capsule_delivery');
    expect(rows[0].state).toBe('pending');
  });

  it('keeps editable_until inside the unlock time', async () => {
    const { rows } = await harness.ownerPool.query<{
      ok: boolean;
    }>(
      `SELECT editable_until <= unlock_at AS ok FROM capsules WHERE id = $1`,
      [capsuleId],
    );

    // A capsule unlocking in two minutes with a fifteen-minute grace window
    // would otherwise still be editable while it was being delivered.
    expect(rows[0].ok).toBe(true);
  });

  it('refuses to seal twice', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/capsules/${capsuleId}/seal`)
      .set('Authorization', `Bearer ${token}`)
      .expect(409);
  });

  it('refuses to add a recipient after sealing', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/capsules/${capsuleId}/recipients`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Late', email: 'late@example.com' })
      .expect(409);
  });

  // ── the freeze ──────────────────────────────────────────────────────────

  it('allows an edit inside the grace window', async () => {
    await request(app.getHttpServer())
      .patch(`/api/v1/capsules/${capsuleId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'For your eighteenth birthday' })
      .expect(200);
  });

  it('the database freezes the message once the grace window passes', async () => {
    // Move the window into the past rather than waiting fifteen minutes.
    await harness.ownerPool.query(
      `UPDATE capsules SET editable_until = now() - interval '1 minute' WHERE id = $1`,
      [capsuleId],
    );

    const res = await request(app.getHttpServer())
      .patch(`/api/v1/capsules/${capsuleId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ note: 'Actually, I changed my mind about all of it.' })
      .expect(400);

    expect(res.body.message).toBeDefined();

    // And the original survived.
    const { rows } = await harness.ownerPool.query<{ sender_note: string }>(
      `SELECT sender_note FROM capsules WHERE id = $1`,
      [capsuleId],
    );
    expect(rows[0].sender_note).toContain('asleep on my shoulder');
  });

  // ── a new date moves the delivery (BE-27) ───────────────────────────────

  describe('rescheduling a sealed capsule', () => {
    const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

    /** A sealed capsule with one recipient, unlocking `minutes` from now. */
    const sealedCapsule = async (minutes: number): Promise<string> => {
      const created = await request(app.getHttpServer())
        .post(`/api/v1/vaults/${vaultId}/capsules`)
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Moved', unlockKind: 'datetime', unlockAt: inMinutes(minutes) })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${created.body.id}/recipients`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Aarti', email: 'aarti@example.com' })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${created.body.id}/seal`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      return created.body.id as string;
    };

    const jobs = async (id: string) =>
      (
        await harness.ownerPool.query<{ id: string; state: string; run_at: Date }>(
          `SELECT id, state, run_at FROM scheduled_jobs
            WHERE kind = 'capsule_delivery' AND payload->>'capsuleId' = $1
            ORDER BY created_at`,
          [id],
        )
      ).rows;

    const capsule = async (id: string) =>
      (
        await harness.ownerPool.query<{
          unlock_at: Date;
          editable_until: Date;
          window_inside: boolean;
        }>(
          `SELECT unlock_at, editable_until, editable_until <= unlock_at AS window_inside
             FROM capsules WHERE id = $1`,
          [id],
        )
      ).rows[0];

    const audits = async (id: string) =>
      (
        await harness.ownerPool.query<{ actor_id: string; metadata: Record<string, string> }>(
          `SELECT actor_id, metadata FROM audit_logs
            WHERE action = 'capsule.rescheduled' AND resource_id = $1`,
          [id],
        )
      ).rows;

    it('an earlier date moves the pending job to it and shrinks the window', async () => {
      const id = await sealedCapsule(365 * 24 * 60);
      const [old] = await jobs(id);
      const next = inMinutes(5);

      const res = await request(app.getHttpServer())
        .patch(`/api/v1/capsules/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ unlockAt: next })
        .expect(200);
      expect(res.body.state).toBe('sealed');

      const after = await jobs(id);
      // The same job, moved, not a second one beside it.
      expect(after).toHaveLength(1);
      expect(after[0].id).toBe(old.id);
      expect(after[0].state).toBe('pending');
      expect(after[0].run_at.toISOString()).toBe(next);

      const c = await capsule(id);
      expect(c.unlock_at.toISOString()).toBe(next);
      // Seal gave a 15-minute window; a 5-minute unlock must close it first.
      expect(c.window_inside).toBe(true);

      const trail = await audits(id);
      expect(trail).toHaveLength(1);
      expect(trail[0].metadata.from).toBe(old.run_at.toISOString());
      expect(trail[0].metadata.to).toBe(next);
    });

    it('a later date moves the job out, so nothing is claimed early', async () => {
      const id = await sealedCapsule(10);
      const before = await capsule(id);
      const next = inMinutes(2 * 365 * 24 * 60);

      await request(app.getHttpServer())
        .patch(`/api/v1/capsules/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ unlockAt: next })
        .expect(200);

      const after = await jobs(id);
      expect(after).toHaveLength(1);
      expect(after[0].run_at.toISOString()).toBe(next);

      // Not due: the worker's claim (`run_at <= now()`) cannot see it.
      const { rows } = await harness.ownerPool.query<{ due: boolean }>(
        `SELECT run_at <= now() AS due FROM scheduled_jobs WHERE id = $1`,
        [after[0].id],
      );
      expect(rows[0].due).toBe(false);

      // A later date never lengthens the window.
      expect((await capsule(id)).editable_until.getTime()).toBe(
        before.editable_until.getTime(),
      );
    });

    it('creates the job when there is no pending one', async () => {
      const id = await sealedCapsule(60);
      await harness.ownerPool.query(
        `UPDATE scheduled_jobs SET state = 'completed', completed_at = now()
          WHERE payload->>'capsuleId' = $1`,
        [id],
      );
      const next = inMinutes(30);

      await request(app.getHttpServer())
        .patch(`/api/v1/capsules/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ unlockAt: next })
        .expect(200);

      const pending = (await jobs(id)).filter((j) => j.state === 'pending');
      expect(pending).toHaveLength(1);
      expect(pending[0].run_at.toISOString()).toBe(next);
      expect((await audits(id))[0].metadata.job).toBe('created');
    });

    it('refuses a date in the past and leaves the job alone', async () => {
      const id = await sealedCapsule(60);
      const [old] = await jobs(id);

      await request(app.getHttpServer())
        .patch(`/api/v1/capsules/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ unlockAt: '2020-01-01T00:00:00Z' })
        .expect(400);

      expect((await jobs(id))[0].run_at.getTime()).toBe(old.run_at.getTime());
    });

    it('after the window closes: 400, as before, and nothing moves', async () => {
      const id = await sealedCapsule(60);
      const [old] = await jobs(id);
      await harness.ownerPool.query(
        `UPDATE capsules SET editable_until = now() - interval '1 minute' WHERE id = $1`,
        [id],
      );

      await request(app.getHttpServer())
        .patch(`/api/v1/capsules/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ unlockAt: inMinutes(30) })
        .expect(400);

      expect((await jobs(id))[0].run_at.getTime()).toBe(old.run_at.getTime());
      expect((await capsule(id)).unlock_at.getTime()).toBe(old.run_at.getTime());
      expect(await audits(id)).toHaveLength(0);
    });

    it('refuses with 409 while a worker holds the job, and rolls the date back', async () => {
      const id = await sealedCapsule(60);
      const [old] = await jobs(id);
      await harness.ownerPool.query(
        `UPDATE scheduled_jobs
            SET state = 'running', locked_by = 'test', locked_until = now() + interval '5 minutes'
          WHERE id = $1`,
        [old.id],
      );

      await request(app.getHttpServer())
        .patch(`/api/v1/capsules/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ unlockAt: inMinutes(30) })
        .expect(409);

      // The date and the delivery still agree.
      expect((await capsule(id)).unlock_at.getTime()).toBe(old.run_at.getTime());
      expect((await jobs(id))[0].run_at.getTime()).toBe(old.run_at.getTime());
      expect(await audits(id)).toHaveLength(0);
    });

    it('refuses with 409 once the capsule is delivering or delivered', async () => {
      for (const state of ['delivering', 'delivered']) {
        const id = await sealedCapsule(60);
        await harness.ownerPool.query(`UPDATE capsules SET state = $2 WHERE id = $1`, [
          id,
          state,
        ]);

        await request(app.getHttpServer())
          .patch(`/api/v1/capsules/${id}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ unlockAt: inMinutes(30) })
          .expect(409);
      }
    });

    it('an edit that keeps the date leaves the job and the trail alone', async () => {
      const id = await sealedCapsule(60);
      const [old] = await jobs(id);

      await request(app.getHttpServer())
        .patch(`/api/v1/capsules/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Renamed', unlockAt: old.run_at.toISOString() })
        .expect(200);

      expect((await jobs(id))[0].run_at.getTime()).toBe(old.run_at.getTime());
      expect(await audits(id)).toHaveLength(0);
    });
  });

  // ── the recipient's side ────────────────────────────────────────────────

  it('a token opens nothing before the capsule is delivered', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/open/${accessToken}`)
      .expect(404);
  });

  it('a wrong token is the same flat 404', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/open/not-a-real-token')
      .expect(404);
  });

  it('opens once delivered, with no account and no session', async () => {
    await harness.ownerPool.query(
      `UPDATE capsules SET state = 'delivered', delivered_at = now() WHERE id = $1`,
      [capsuleId],
    );

    const res = await request(app.getHttpServer())
      .get(`/api/v1/open/${accessToken}`)
      .expect(200);

    expect(res.body.note).toContain('asleep on my shoulder');
    expect(res.body.from).toBeDefined();
    expect(res.body.memories).toHaveLength(1);
  });

  it('records the FIRST opening, not the most recent', async () => {
    const { rows: before } = await harness.ownerPool.query<{ t: Date }>(
      `SELECT first_opened_at AS t FROM capsules WHERE id = $1`,
      [capsuleId],
    );

    await request(app.getHttpServer())
      .get(`/api/v1/open/${accessToken}`)
      .expect(200);

    const { rows: after } = await harness.ownerPool.query<{ t: Date }>(
      `SELECT first_opened_at AS t FROM capsules WHERE id = $1`,
      [capsuleId],
    );

    // "She opened it on her eighteenth birthday" is the fact worth keeping.
    expect(after[0].t.getTime()).toBe(before[0].t.getTime());
  });

  it('lets the recipient reply', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/open/${accessToken}/reply`)
      .send({ body: 'I read it on the morning of my birthday. Thank you.' })
      .expect(201);

    expect(res.body.posted).toBe(true);
  });

  it('a reply with a bad token is the same flat 404, not a 500', async () => {
    const bad = await request(app.getHttpServer())
      .post(`/api/v1/open/${'x'.repeat(43)}/reply`)
      .send({ body: 'hello' })
      .expect(404);
    const open = await request(app.getHttpServer())
      .get(`/api/v1/open/${'x'.repeat(43)}`)
      .expect(404);

    expect(bad.body).toEqual(open.body);
  });

  // ── the sender reads replies (BE-25) ────────────────────────────────────

  describe('replies list', () => {
    let memberToken: string;

    beforeAll(async () => {
      // A second member of the SAME vault: may read the capsule, not its replies.
      const MEMBER = 'kiran@example.com';
      memberToken = await signIn(MEMBER);
      await harness.ownerPool.query(
        `INSERT INTO vault_members (vault_id, user_id, role)
         SELECT $1, id, 'contributor' FROM users WHERE email = $2`,
        [vaultId, MEMBER],
      );

      // The first reply was posted above; a second one, so order is provable.
      await request(app.getHttpServer())
        .post(`/api/v1/open/${accessToken}/reply`)
        .send({ body: 'I read it again tonight.' })
        .expect(201);
    });

    it('the owner sees every reply, newest first, with who wrote it', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/capsules/${capsuleId}/replies`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(res.body.items.map((r: { body: string }) => r.body)).toEqual([
        'I read it again tonight.',
        'I read it on the morning of my birthday. Thank you.',
      ]);
      expect(res.body.items[0].recipient).toEqual({
        id: expect.any(String),
        name: 'Aarti',
        memberId: null,
      });
      expect(res.body.items[0].media).toBeNull();
      expect(res.body.nextCursor).toBeNull();
    });

    it('pages with a cursor', async () => {
      const first = await request(app.getHttpServer())
        .get(`/api/v1/capsules/${capsuleId}/replies?limit=1`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(first.body.items).toHaveLength(1);
      expect(first.body.nextCursor).toEqual(expect.any(String));

      const second = await request(app.getHttpServer())
        .get(`/api/v1/capsules/${capsuleId}/replies?limit=1&cursor=${first.body.nextCursor}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(second.body.items).toHaveLength(1);
      expect(second.body.items[0].id).not.toBe(first.body.items[0].id);
      expect(second.body.nextCursor).toBeNull();

      await request(app.getHttpServer())
        .get(`/api/v1/capsules/${capsuleId}/replies?cursor=not-ours`)
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
    });

    it('another member of the same vault gets 404', async () => {
      // They can read the capsule itself…
      const capsule = await request(app.getHttpServer())
        .get(`/api/v1/capsules/${capsuleId}`)
        .set('Authorization', `Bearer ${memberToken}`)
        .expect(200);
      expect(capsule.body.replyCount).toBeNull();

      // …but not what was written back to its sender.
      await request(app.getHttpServer())
        .get(`/api/v1/capsules/${capsuleId}/replies`)
        .set('Authorization', `Bearer ${memberToken}`)
        .expect(404);
    });

    it('a stranger gets 404 too', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/capsules/${capsuleId}/replies`)
        .set('Authorization', `Bearer ${strangerToken}`)
        .expect(404);
    });

    it('replyCount is on the capsule and the list, for the owner', async () => {
      const one = await request(app.getHttpServer())
        .get(`/api/v1/capsules/${capsuleId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(one.body.replyCount).toBe(2);

      const list = await request(app.getHttpServer())
        .get(`/api/v1/vaults/${vaultId}/capsules`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const row = list.body.capsules.find((c: { id: string }) => c.id === capsuleId);
      expect(row.replyCount).toBe(2);
    });

    it('a capsule with no replies is an empty list, not a 404', async () => {
      const draft = await request(app.getHttpServer())
        .post(`/api/v1/vaults/${vaultId}/capsules`)
        .set('Authorization', `Bearer ${token}`)
        .send({ unlockKind: 'datetime', unlockAt: future() })
        .expect(201);

      const res = await request(app.getHttpServer())
        .get(`/api/v1/capsules/${draft.body.id}/replies`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(res.body).toEqual({ items: [], nextCursor: null });
    });
  });

  // ── withdrawing ─────────────────────────────────────────────────────────

  it('cancels a sealed capsule without deleting its job', async () => {
    const draft = await request(app.getHttpServer())
      .post(`/api/v1/vaults/${vaultId}/capsules`)
      .set('Authorization', `Bearer ${token}`)
      .send({ unlockKind: 'datetime', unlockAt: future(), note: 'withdrawn' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/capsules/${draft.body.id}/recipients`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Nobody', email: 'nobody-else@example.com' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/capsules/${draft.body.id}/seal`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const res = await request(app.getHttpServer())
      .post(`/api/v1/capsules/${draft.body.id}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body.state).toBe('cancelled');

    // The job stays. The worker completes it without sending, which keeps the
    // record that something was scheduled and then withdrawn.
    const { rows } = await harness.ownerPool.query(
      `SELECT state FROM scheduled_jobs WHERE payload->>'capsuleId' = $1`,
      [draft.body.id],
    );
    expect(rows).toHaveLength(1);
  });

  it('a stranger cannot see, seal or cancel somebody else’s capsule', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/capsules/${capsuleId}`)
      .set('Authorization', `Bearer ${strangerToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .post(`/api/v1/capsules/${capsuleId}/cancel`)
      .set('Authorization', `Bearer ${strangerToken}`)
      .expect(404);
  });

  it('requires a session for the sender-side endpoints', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/vaults/${vaultId}/capsules`)
      .expect(401);
  });

  // ── the open link carries the media (BE-22) ─────────────────────────────

  describe('media in the open response', () => {
    let mediaToken: string;
    let mediaCapsuleId: string;
    let senderId: string;
    const keys: Record<string, string> = {};
    const ids: Record<string, string> = {};

    async function newMemory(title: string, clientId: string): Promise<string> {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/vaults/${vaultId}/memories`)
        .set('Authorization', `Bearer ${token}`)
        .send({ title, occurredAt: '2026-04-01T00:00:00Z', clientId })
        .expect(201);
      return res.body.id;
    }

    async function asset(
      memory: string,
      name: string,
      kind: 'image' | 'video' | 'audio',
      mime: string,
      extra: { sortOrder?: number; deleted?: boolean; derived?: boolean } = {},
    ): Promise<string> {
      const { rows } = await harness.ownerPool.query<{ id: string }>(
        `SELECT uuid_generate_v7() AS id`,
      );
      const id = rows[0].id;
      const base = `vault/${vaultId}/memory/${memory}/asset/${id}`;
      keys[name] = `${base}/original`;
      if (extra.derived) {
        keys[`${name}.thumb`] = `${base}/thumb`;
        keys[`${name}.preview`] = `${base}/preview`;
        if (kind === 'video') keys[`${name}.poster`] = `${base}/poster`;
      }

      await harness.ownerPool.query(
        `INSERT INTO media_assets
           (id, memory_id, vault_id, owner_id, kind, mime, bytes, width, height,
            duration_ms, storage_key, thumb_key, preview_key, poster_key,
            blurhash, checksum_sha256, sort_order, deleted_at)
         VALUES ($1, $2, $3, $4, $5, $6, 1000, $7, $8, $9, $10, $11, $12, $13,
                 $14, repeat('a', 64), $15, $16)`,
        [
          id,
          memory,
          vaultId,
          senderId,
          kind,
          mime,
          kind === 'audio' ? null : 1920,
          kind === 'audio' ? null : 1080,
          kind === 'image' ? null : 12_000,
          keys[name],
          keys[`${name}.thumb`] ?? null,
          keys[`${name}.preview`] ?? null,
          keys[`${name}.poster`] ?? null,
          kind === 'audio' ? null : 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
          extra.sortOrder ?? 0,
          extra.deleted ? new Date() : null,
        ],
      );
      ids[name] = id;
      return id;
    }

    beforeAll(async () => {
      const { rows } = await harness.ownerPool.query<{ id: string }>(
        `SELECT id FROM users WHERE email = $1`,
        [SENDER],
      );
      senderId = rows[0].id;

      const photoMemory = await newMemory('Her first photograph', '22222222-2222-4222-8222-222222222222');
      const videoMemory = await newMemory('First steps', '33333333-3333-4333-8333-333333333333');
      const audioMemory = await newMemory('Her grandfather singing', '44444444-4444-4444-8444-444444444444');

      // Two photos, inserted out of order, so the response order is proven to
      // come from sort_order rather than from insertion.
      await asset(photoMemory, 'photo2', 'image', 'image/jpeg', { sortOrder: 2 });
      await asset(photoMemory, 'photo', 'image', 'image/jpeg', { sortOrder: 1, derived: true });
      await asset(photoMemory, 'trashed', 'image', 'image/jpeg', { deleted: true });
      await asset(videoMemory, 'video', 'video', 'video/mp4', { derived: true });
      await asset(audioMemory, 'audio', 'audio', 'audio/mp4');
      await asset(photoMemory, 'avatar', 'image', 'image/jpeg', { sortOrder: 9 });

      await harness.ownerPool.query(
        `UPDATE memories SET cover_media_id = $2 WHERE id = $1`,
        [photoMemory, ids.photo],
      );
      // A cover in the trash must not be returned as a cover.
      await harness.ownerPool.query(
        `UPDATE memories SET cover_media_id = $2 WHERE id = $1`,
        [audioMemory, ids.trashed],
      );
      await harness.ownerPool.query(
        `UPDATE users SET avatar_media_id = $2 WHERE id = $1`,
        [senderId, ids.avatar],
      );

      const draft = await request(app.getHttpServer())
        .post(`/api/v1/vaults/${vaultId}/capsules`)
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Everything I kept', unlockKind: 'datetime', unlockAt: future() })
        .expect(201);
      mediaCapsuleId = draft.body.id;

      const recipient = await request(app.getHttpServer())
        .post(`/api/v1/capsules/${mediaCapsuleId}/recipients`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Aarti', email: 'aarti@example.com' })
        .expect(201);
      mediaToken = generateSessionToken();
      await harness.ownerPool.query(
        `UPDATE capsule_recipients SET access_token_hash = $2 WHERE id = $1`,
        [recipient.body.id, hashToken(mediaToken)],
      );

      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${mediaCapsuleId}/memories`)
        .set('Authorization', `Bearer ${token}`)
        .send({ memoryIds: [photoMemory, videoMemory, audioMemory] })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${mediaCapsuleId}/seal`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    });

    it('before delivery, the token gets the same flat 404 as a bad one', async () => {
      const early = await request(app.getHttpServer())
        .get(`/api/v1/open/${mediaToken}`)
        .expect(404);
      const bogus = await request(app.getHttpServer())
        .get(`/api/v1/open/${'x'.repeat(43)}`)
        .expect(404);

      expect(early.body).toEqual(bogus.body);
    });

    it('returns every live image, video and audio with signed URLs', async () => {
      await harness.ownerPool.query(
        `UPDATE capsules SET state = 'delivered', delivered_at = now() WHERE id = $1`,
        [mediaCapsuleId],
      );

      const res = await request(app.getHttpServer())
        .get(`/api/v1/open/${mediaToken}`)
        .expect(200);

      expect(res.body.urlExpiresInSeconds).toBe(3600);

      const byTitle = Object.fromEntries(
        res.body.memories.map((m: { title: string }) => [m.title, m]),
      );
      const photos = byTitle['Her first photograph'];
      const video = byTitle['First steps'];
      const audio = byTitle['Her grandfather singing'];

      // Sorted by sort_order (1, 2, 9), not insertion order; the trashed row
      // is nowhere.
      expect(photos.media.map((a: { id: string }) => a.id)).toEqual([
        ids.photo,
        ids.photo2,
        ids.avatar,
      ]);
      expect(photos.coverMediaId).toBe(ids.photo);
      expect(audio.coverMediaId).toBeNull();

      const signedKey = (url: string | null) =>
        url ? storage.signed.get(url)?.key : null;

      // "Opening each URL downloads the right file": each URL was signed for
      // exactly the object it claims to be, with the open-link lifetime.
      const photo = photos.media[0];
      expect(photo).toMatchObject({ kind: 'image', mime: 'image/jpeg', width: 1920, height: 1080 });
      expect(photo.blurhash).toBeTruthy();
      expect(signedKey(photo.url)).toBe(keys.photo);
      expect(signedKey(photo.thumbUrl)).toBe(keys['photo.thumb']);
      expect(signedKey(photo.previewUrl)).toBe(keys['photo.preview']);
      expect(photo.posterUrl).toBeNull();
      expect(storage.signed.get(photo.url)?.ttl).toBe(3600);

      const clip = video.media[0];
      expect(clip).toMatchObject({ kind: 'video', mime: 'video/mp4', durationMs: 12_000 });
      expect(signedKey(clip.url)).toBe(keys.video);
      expect(signedKey(clip.posterUrl)).toBe(keys['video.poster']);

      const voice = audio.media[0];
      expect(voice).toMatchObject({ kind: 'audio', mime: 'audio/mp4', durationMs: 12_000 });
      expect(signedKey(voice.url)).toBe(keys.audio);
      expect(voice.thumbUrl).toBeNull();

      expect(signedKey(res.body.fromAvatarUrl)).toBe(keys.avatar);
    });

    it('never puts a storage key or a key field in the JSON', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/open/${mediaToken}`)
        .expect(200);

      const body = JSON.stringify(res.body);
      expect(body).not.toMatch(/storage/i);
      expect(body).not.toMatch(/Key"/);
      expect(body).not.toContain(`vault/${vaultId}`);
      for (const key of Object.values(keys)) expect(body).not.toContain(key);
    });

    it('a reply with media comes back signed to its sender, with no storage key', async () => {
      await harness.ownerPool.query(
        `INSERT INTO capsule_replies (id, capsule_id, recipient_id, body, media_asset_id)
         SELECT uuid_generate_v7(), capsule_id, id, NULL, $2
           FROM capsule_recipients WHERE capsule_id = $1`,
        [mediaCapsuleId, ids.photo],
      );

      const res = await request(app.getHttpServer())
        .get(`/api/v1/capsules/${mediaCapsuleId}/replies`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const [reply] = res.body.items;
      expect(reply.body).toBeNull();
      expect(reply.media).toMatchObject({ id: ids.photo, kind: 'image', mime: 'image/jpeg' });
      expect(storage.signed.get(reply.media.url)?.key).toBe(keys.photo);
      expect(storage.signed.get(reply.media.thumbUrl)?.key).toBe(keys['photo.thumb']);

      const body = JSON.stringify(res.body);
      expect(body).not.toMatch(/storage/i);
      expect(body).not.toContain(`vault/${vaultId}`);
    });

    // ── a photo or voice note on a reply, by token (BE-26) ──────────────

    describe('reply attachments by token', () => {
      const upload = (tok: string, over: Record<string, unknown> = {}) =>
        request(app.getHttpServer())
          .post(`/api/v1/open/${tok}/uploads`)
          .send({
            filename: 'me.jpg',
            contentType: 'image/jpeg',
            bytes: 2000,
            kind: 'image',
            clientId: randomUUID(),
            ...over,
          });

      /** Start, PUT (simulated) and complete; returns the mediaId. */
      async function attach(tok: string, bytes = 2000): Promise<string> {
        const start = await upload(tok, { bytes }).expect(201);
        storage.put(storage.uploads.at(-1)!, bytes, 'image/jpeg');
        const done = await request(app.getHttpServer())
          .post(`/api/v1/open/${tok}/uploads/${start.body.uploadId}/complete`)
          .send({ kind: 'image', contentType: 'image/jpeg' })
          .expect(200);
        return done.body.mediaId;
      }

      it('attaches a photo: stored in the sender’s vault, billed to the sender, shown in their replies', async () => {
        const { rows: before } = await harness.ownerPool.query<{ used: string }>(
          `SELECT storage_used_bytes AS used FROM users WHERE id = $1`,
          [senderId],
        );

        const start = await upload(mediaToken).expect(201);
        expect(start.body).toMatchObject({ uploadId: expect.any(String), method: 'PUT' });
        expect(JSON.stringify(start.body)).not.toMatch(/vault\//);

        const key = storage.uploads.at(-1)!;
        expect(key).toMatch(new RegExp(`^vault/${vaultId}/reply/[0-9a-f-]+/asset/[0-9a-f-]+/original$`));

        // Not uploaded yet: the store is asked, not the client.
        await request(app.getHttpServer())
          .post(`/api/v1/open/${mediaToken}/uploads/${start.body.uploadId}/complete`)
          .send({ kind: 'image', contentType: 'image/jpeg' })
          .expect(409);

        storage.put(key, 2000, 'image/jpeg');
        const done = await request(app.getHttpServer())
          .post(`/api/v1/open/${mediaToken}/uploads/${start.body.uploadId}/complete`)
          .send({ kind: 'image', contentType: 'image/jpeg' })
          .expect(200);
        const mediaId = done.body.mediaId;

        const { rows } = await harness.ownerPool.query<{
          memory_id: string | null;
          reply_recipient_id: string | null;
          owner_id: string;
          vault_id: string;
        }>(`SELECT memory_id, reply_recipient_id, owner_id, vault_id FROM media_assets WHERE id = $1`, [mediaId]);
        expect(rows[0]).toMatchObject({ memory_id: null, owner_id: senderId, vault_id: vaultId });
        expect(rows[0].reply_recipient_id).toBeTruthy();

        const { rows: after } = await harness.ownerPool.query<{ used: string }>(
          `SELECT storage_used_bytes AS used FROM users WHERE id = $1`,
          [senderId],
        );
        expect(BigInt(after[0].used) - BigInt(before[0].used)).toBe(2000n);

        // A photo on its own is a whole reply.
        await request(app.getHttpServer())
          .post(`/api/v1/open/${mediaToken}/reply`)
          .send({ mediaId })
          .expect(201);

        const replies = await request(app.getHttpServer())
          .get(`/api/v1/capsules/${mediaCapsuleId}/replies`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200);
        expect(replies.body.items[0].media.id).toBe(mediaId);
        expect(storage.signed.get(replies.body.items[0].media.url)?.key).toBe(key);

        // One attachment, one reply.
        await request(app.getHttpServer())
          .post(`/api/v1/open/${mediaToken}/reply`)
          .send({ body: 'again', mediaId })
          .expect(400);
      });

      it('refuses a wrong type or an oversized file before signing anything', async () => {
        const signedBefore = storage.uploads.length;

        await upload(mediaToken, { kind: 'video', contentType: 'video/mp4' }).expect(400);
        await upload(mediaToken, { contentType: 'image/gif' }).expect(400);
        await upload(mediaToken, { contentType: 'audio/mpeg' }).expect(400);
        await upload(mediaToken, { bytes: 15 * 1024 * 1024 + 1 }).expect(400);
        await upload(mediaToken, {
          kind: 'audio',
          contentType: 'audio/mp4',
          bytes: 10 * 1024 * 1024 + 1,
        }).expect(400);

        expect(storage.uploads.length).toBe(signedBefore);
      });

      it('refuses a stored file whose real type is not allowed', async () => {
        const start = await upload(mediaToken).expect(201);
        storage.put(storage.uploads.at(-1)!, 2000, 'text/html');
        await request(app.getHttpServer())
          .post(`/api/v1/open/${mediaToken}/uploads/${start.body.uploadId}/complete`)
          .send({ kind: 'image', contentType: 'image/jpeg' })
          .expect(422);
      });

      it('refuses a mediaId uploaded with another token', async () => {
        // Uploaded under the first capsule's link…
        const otherMedia = await attach(accessToken);

        // …and offered under this one.
        await request(app.getHttpServer())
          .post(`/api/v1/open/${mediaToken}/reply`)
          .send({ body: 'look', mediaId: otherMedia })
          .expect(400);

        // Nor can anyone attach a file from the sender's own archive.
        await request(app.getHttpServer())
          .post(`/api/v1/open/${mediaToken}/reply`)
          .send({ body: 'look', mediaId: ids.photo2 })
          .expect(400);

        // Nor complete somebody else's upload.
        const start = await upload(accessToken).expect(201);
        await request(app.getHttpServer())
          .post(`/api/v1/open/${mediaToken}/uploads/${start.body.uploadId}/complete`)
          .send({ kind: 'image', contentType: 'image/jpeg' })
          .expect(404);
      });

      it('a bad token uploads nothing', async () => {
        await upload('x'.repeat(43)).expect(404);
      });

      it('rate-limits uploads per link', async () => {
        // accessToken has opened 2 sessions above; the 20th of the day is the last.
        for (let i = 0; i < 18; i++) await upload(accessToken).expect(201);
        await upload(accessToken).expect(429);
      });
    });

    it('signs fresh URLs on every call', async () => {
      const a = await request(app.getHttpServer()).get(`/api/v1/open/${mediaToken}`).expect(200);
      const b = await request(app.getHttpServer()).get(`/api/v1/open/${mediaToken}`).expect(200);

      expect(a.body.memories[0].media[0].url).not.toBe(b.body.memories[0].media[0].url);
    });
  });

  // ── capsules sent to a user with the app (BE-30) ────────────────────────

  describe('received capsules', () => {
    const RECIPIENT = 'aarti.app@example.com';
    const UNVERIFIED = 'unverified@example.com';
    let recipientToken: string;
    let unverifiedToken: string;

    beforeAll(async () => {
      recipientToken = await signIn(RECIPIENT);
      unverifiedToken = await signIn(UNVERIFIED);
      // An address the user never proved is not theirs to receive at.
      await harness.ownerPool.query(
        `UPDATE users SET email_verified_at = NULL WHERE email = $1`,
        [UNVERIFIED],
      );
    });

    /** A sealed capsule from the sender to `email`, with one memory. */
    const sealedTo = async (email: string): Promise<{ id: string; recipientId: string }> => {
      const created = await request(app.getHttpServer())
        .post(`/api/v1/vaults/${vaultId}/capsules`)
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'For you', note: 'Read this slowly.', unlockKind: 'datetime', unlockAt: future() })
        .expect(201);
      const id = created.body.id as string;
      const r = await request(app.getHttpServer())
        .post(`/api/v1/capsules/${id}/recipients`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Aarti', email })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${id}/memories`)
        .set('Authorization', `Bearer ${token}`)
        .send({ memoryIds: [memoryId] })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${id}/seal`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      return { id, recipientId: r.body.id as string };
    };

    /** What the worker does at delivery, without the worker; returns the link token. */
    const deliver = async (c: { id: string; recipientId: string }, link = true) => {
      const raw = generateSessionToken();
      await harness.ownerPool.query(
        `UPDATE capsule_recipients SET access_token_hash = $2, delivered_at = now() WHERE id = $1`,
        [c.recipientId, hashToken(raw)],
      );
      await harness.ownerPool.query(
        `UPDATE capsules SET state = 'delivered', delivered_at = now() WHERE id = $1`,
        [c.id],
      );
      if (link) {
        await harness.ownerPool.query(`SELECT * FROM app_link_delivered_recipients($1)`, [c.id]);
      }
      return raw;
    };

    const received = (as: string) =>
      request(app.getHttpServer())
        .get('/api/v1/me/received-capsules')
        .set('Authorization', `Bearer ${as}`);

    it('shows nothing before delivery, not even the title', async () => {
      const c = await sealedTo(RECIPIENT);
      // Even a row linked early (it never is) opens nothing while sealed.
      await harness.ownerPool.query(
        `UPDATE capsule_recipients SET user_id = (SELECT id FROM users WHERE email = $2) WHERE id = $1`,
        [c.recipientId, RECIPIENT],
      );

      const list = await received(recipientToken).expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(c.id);
      expect(JSON.stringify(list.body)).not.toContain('For you');

      await request(app.getHttpServer())
        .get(`/api/v1/me/received-capsules/${c.id}`)
        .set('Authorization', `Bearer ${recipientToken}`)
        .expect(404);
      await request(app.getHttpServer())
        .post(`/api/v1/me/received-capsules/${c.id}/reply`)
        .set('Authorization', `Bearer ${recipientToken}`)
        .send({ body: 'too early' })
        .expect(404);
    });

    it('matches by verified email at delivery: listed, opened, replied to', async () => {
      const c = await sealedTo(RECIPIENT);
      await deliver(c);

      const list = await received(recipientToken).expect(200);
      const item = list.body.items.find((i: { id: string }) => i.id === c.id);
      expect(item).toMatchObject({ title: 'For you', from: { name: expect.any(String) } });
      expect(item.deliveredAt).toEqual(expect.any(String));
      expect(item.openedAt).toBeNull();

      const opened = await request(app.getHttpServer())
        .get(`/api/v1/me/received-capsules/${c.id}`)
        .set('Authorization', `Bearer ${recipientToken}`)
        .expect(200);
      expect(opened.body.note).toBe('Read this slowly.');
      expect(opened.body.memories).toHaveLength(1);

      await request(app.getHttpServer())
        .post(`/api/v1/me/received-capsules/${c.id}/reply`)
        .set('Authorization', `Bearer ${recipientToken}`)
        .send({ body: 'Thank you, from the app.' })
        .expect(201);

      const replies = await request(app.getHttpServer())
        .get(`/api/v1/capsules/${c.id}/replies`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(replies.body.items[0].body).toBe('Thank you, from the app.');

      // Opening from the app is an opening.
      const again = await received(recipientToken).expect(200);
      expect(again.body.items.find((i: { id: string }) => i.id === c.id).openedAt).not.toBeNull();
    });

    it('an address verified after delivery still finds the capsule', async () => {
      const c = await sealedTo(RECIPIENT);
      await deliver(c, false);

      const list = await received(recipientToken).expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).toContain(c.id);
    });

    it('an unverified matching email sees nothing', async () => {
      const c = await sealedTo(UNVERIFIED);
      await deliver(c);

      const list = await received(unverifiedToken).expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(c.id);
      await request(app.getHttpServer())
        .get(`/api/v1/me/received-capsules/${c.id}`)
        .set('Authorization', `Bearer ${unverifiedToken}`)
        .expect(404);
    });

    it('somebody else never sees it', async () => {
      const c = await sealedTo(RECIPIENT);
      await deliver(c);

      const list = await received(strangerToken).expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(c.id);
      await request(app.getHttpServer())
        .get(`/api/v1/me/received-capsules/${c.id}`)
        .set('Authorization', `Bearer ${strangerToken}`)
        .expect(404);
    });

    it('"save to my account" with the link, once, for one account', async () => {
      const c = await sealedTo('someone.else@example.com');

      // Before delivery the link proves nothing.
      const early = generateSessionToken();
      await harness.ownerPool.query(
        `UPDATE capsule_recipients SET access_token_hash = $2 WHERE id = $1`,
        [c.recipientId, hashToken(early)],
      );
      await request(app.getHttpServer())
        .post('/api/v1/me/received-capsules/claim')
        .set('Authorization', `Bearer ${strangerToken}`)
        .send({ token: early })
        .expect(404);

      const link = await deliver(c);

      const saved = await request(app.getHttpServer())
        .post('/api/v1/me/received-capsules/claim')
        .set('Authorization', `Bearer ${strangerToken}`)
        .send({ token: link })
        .expect(200);
      expect(saved.body).toEqual({ id: c.id });

      // Idempotent for the same account; refused for another.
      await request(app.getHttpServer())
        .post('/api/v1/me/received-capsules/claim')
        .set('Authorization', `Bearer ${strangerToken}`)
        .send({ token: link })
        .expect(200);
      await request(app.getHttpServer())
        .post('/api/v1/me/received-capsules/claim')
        .set('Authorization', `Bearer ${recipientToken}`)
        .send({ token: link })
        .expect(409);

      const list = await received(strangerToken).expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).toContain(c.id);

      // A bad token is the same flat 404 as the link itself.
      await request(app.getHttpServer())
        .post('/api/v1/me/received-capsules/claim')
        .set('Authorization', `Bearer ${strangerToken}`)
        .send({ token: 'x'.repeat(43) })
        .expect(404);
    });

    it('needs a session', async () => {
      await request(app.getHttpServer()).get('/api/v1/me/received-capsules').expect(401);
    });

    it('pages newest delivery first', async () => {
      const first = await received(recipientToken).query({ limit: 1 }).expect(200);
      expect(first.body.items).toHaveLength(1);
      expect(first.body.nextCursor).toEqual(expect.any(String));

      const second = await received(recipientToken)
        .query({ limit: 1, cursor: first.body.nextCursor })
        .expect(200);
      expect(second.body.items[0].id).not.toBe(first.body.items[0].id);

      await received(recipientToken).query({ cursor: 'nope' }).expect(400);
    });
  });

  // ── a capsule's cover photo (BE-32) ─────────────────────────────────────

  describe('cover photo', () => {
    let coverCapsuleId: string;
    let senderId: string;
    const ids: Record<string, string> = {};
    const keys: Record<string, string> = {};

    /** Which storage key a signed URL in a response was made for. */
    const keyOf = (url: string | null) => (url ? storage.signed.get(url)?.key : null);

    async function newMemory(title: string, occurredAt: string, clientId: string) {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/vaults/${vaultId}/memories`)
        .set('Authorization', `Bearer ${token}`)
        .send({ title, occurredAt, clientId })
        .expect(201);
      return res.body.id as string;
    }

    async function asset(
      memory: string,
      name: string,
      kind: 'image' | 'video' | 'audio',
      opts: { sortOrder?: number; derived?: boolean } = {},
    ) {
      const { rows } = await harness.ownerPool.query<{ id: string }>(
        `SELECT uuid_generate_v7() AS id`,
      );
      const id = rows[0].id;
      const base = `vault/${vaultId}/memory/${memory}/asset/${id}`;
      keys[name] = `${base}/original`;
      if (opts.derived) {
        keys[`${name}.thumb`] = `${base}/thumb`;
        if (kind === 'video') keys[`${name}.poster`] = `${base}/poster`;
      }
      await harness.ownerPool.query(
        `INSERT INTO media_assets
           (id, memory_id, vault_id, owner_id, kind, mime, bytes, storage_key,
            thumb_key, poster_key, checksum_sha256, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, 1000, $7, $8, $9, repeat('b', 64), $10)`,
        [
          id,
          memory,
          vaultId,
          senderId,
          kind,
          { image: 'image/jpeg', video: 'video/mp4', audio: 'audio/mp4' }[kind],
          keys[name],
          keys[`${name}.thumb`] ?? null,
          keys[`${name}.poster`] ?? null,
          opts.sortOrder ?? 0,
        ],
      );
      ids[name] = id;
      return id;
    }

    const patch = (body: Record<string, unknown>, as = token) =>
      request(app.getHttpServer())
        .patch(`/api/v1/capsules/${coverCapsuleId}`)
        .set('Authorization', `Bearer ${as}`)
        .send(body);

    const getCapsule = async () =>
      (
        await request(app.getHttpServer())
          .get(`/api/v1/capsules/${coverCapsuleId}`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200)
      ).body;

    beforeAll(async () => {
      const { rows } = await harness.ownerPool.query<{ id: string }>(
        `SELECT id FROM users WHERE email = $1`,
        [SENDER],
      );
      senderId = rows[0].id;

      // The earliest memory: audio first in sort order (never a cover), two
      // photos, and its own cover set to the one that is NOT first.
      const early = await newMemory('Beach, 2010', '2010-06-01T00:00:00Z', 'c0000000-0000-4000-8000-000000000001');
      await asset(early, 'audio', 'audio', { sortOrder: 0 });
      await asset(early, 'photoSecond', 'image', { sortOrder: 2 });
      await asset(early, 'photoFirst', 'image', { sortOrder: 1, derived: true });
      await harness.ownerPool.query(`UPDATE memories SET cover_media_id = $2 WHERE id = $1`, [
        early,
        ids.photoSecond,
      ]);

      const later = await newMemory('First steps, 2020', '2020-06-01T00:00:00Z', 'c0000000-0000-4000-8000-000000000002');
      await asset(later, 'video', 'video', { derived: true });

      const outside = await newMemory('Not in the capsule', '2000-01-01T00:00:00Z', 'c0000000-0000-4000-8000-000000000003');
      await asset(outside, 'outsider', 'image');

      const created = await request(app.getHttpServer())
        .post(`/api/v1/vaults/${vaultId}/capsules`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Covered',
          unlockKind: 'datetime',
          // Soon, so it is at the top of Home and inside a short calendar range.
          unlockAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
        })
        .expect(201);
      coverCapsuleId = created.body.id;

      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${coverCapsuleId}/memories`)
        .set('Authorization', `Bearer ${token}`)
        .send({ memoryIds: [early, later] })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${coverCapsuleId}/recipients`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Aarti', email: 'cover-recipient@example.com' })
        .expect(201);
    });

    it('with no chosen cover, uses the earliest memory’s own cover', async () => {
      const c = await getCapsule();
      expect(c.coverMediaId).toBeNull();
      // The memory's cover wins over sort order; audio is never a cover.
      expect(keyOf(c.coverUrl)).toBe(keys.photoSecond);
      // No thumbnail made yet: the thumb URL still works, on the picture.
      expect(keyOf(c.coverThumbUrl)).toBe(keys.photoSecond);
    });

    it('may be changed after sealing, when the message itself is frozen', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/capsules/${coverCapsuleId}/seal`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      await harness.ownerPool.query(
        `UPDATE capsules SET editable_until = now() - interval '1 minute' WHERE id = $1`,
        [coverCapsuleId],
      );

      const res = await patch({ coverMediaId: ids.video }).expect(200);
      expect(res.body.coverMediaId).toBe(ids.video);
      // A video's cover is its poster frame, never the video file.
      expect(keyOf(res.body.coverUrl)).toBe(keys['video.poster']);
      expect(keyOf(res.body.coverThumbUrl)).toBe(keys['video.thumb']);

      // The freeze still holds for everything that IS the message.
      await patch({ title: 'Rewritten' }).expect(400);
    });

    it('shows the new cover on Home, Calendar and the capsule list', async () => {
      const home = await request(app.getHttpServer())
        .get('/api/v1/moments/upcoming')
        .query({ types: 'capsule', limit: 20 })
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const onHome = home.body.items.find((i: { id: string }) => i.id === coverCapsuleId);
      expect(keyOf(onHome.coverThumbUrl)).toBe(keys['video.thumb']);
      expect(keyOf(onHome.coverUrl)).toBe(keys['video.poster']);

      const day = (offset: number) =>
        new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
      const calendar = await request(app.getHttpServer())
        .get('/api/v1/calendar')
        .query({ from: day(-1), to: day(2), types: 'capsule' })
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const onCalendar = calendar.body.items.find((i: { id: string }) => i.id === coverCapsuleId);
      expect(keyOf(onCalendar.coverThumbUrl)).toBe(keys['video.thumb']);

      const list = await request(app.getHttpServer())
        .get(`/api/v1/vaults/${vaultId}/capsules`)
        .query({ limit: 100 })
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const inList = list.body.capsules.find((c: { id: string }) => c.id === coverCapsuleId);
      expect(inList.coverMediaId).toBe(ids.video);
      expect(keyOf(inList.coverUrl)).toBe(keys['video.poster']);
    });

    it('gives other moment types no cover fields with values', async () => {
      const home = await request(app.getHttpServer())
        .get('/api/v1/moments/upcoming')
        .query({ limit: 20 })
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      for (const item of home.body.items.filter((i: { type: string }) => i.type !== 'capsule')) {
        expect(item.coverUrl).toBeNull();
        expect(item.coverThumbUrl).toBeNull();
      }
    });

    it('refuses a cover from outside the capsule, audio, or nothing at all', async () => {
      for (const coverMediaId of [ids.outsider, ids.audio, '00000000-0000-4000-8000-000000000000']) {
        const res = await patch({ coverMediaId }).expect(400);
        expect(JSON.stringify(res.body)).toContain('coverMediaId');
      }
      expect((await getCapsule()).coverMediaId).toBe(ids.video);
    });

    it('lets only the owner choose it', async () => {
      await patch({ coverMediaId: ids.photoFirst }, strangerToken).expect(404);
    });

    it('null clears the choice, back to the first memory’s cover', async () => {
      const res = await patch({ coverMediaId: null }).expect(200);
      expect(res.body.coverMediaId).toBeNull();
      expect(keyOf(res.body.coverUrl)).toBe(keys.photoSecond);
    });

    it('ignores a chosen cover whose memory has been deleted', async () => {
      await patch({ coverMediaId: ids.photoFirst }).expect(200);
      expect(keyOf((await getCapsule()).coverUrl)).toBe(keys.photoFirst);

      await harness.ownerPool.query(
        `UPDATE memories SET deleted_at = now() WHERE id = (SELECT memory_id FROM media_assets WHERE id = $1)`,
        [ids.photoFirst],
      );
      // The early memory is gone, so the 2020 video is now the first picture.
      expect(keyOf((await getCapsule()).coverUrl)).toBe(keys['video.poster']);
    });

    it('is on the recipient’s Received list once delivered', async () => {
      const { rows } = await harness.ownerPool.query<{ id: string }>(
        `SELECT id FROM users WHERE email = $1`,
        [STRANGER],
      );
      await harness.ownerPool.query(
        `UPDATE capsules SET state = 'delivered', delivered_at = now() WHERE id = $1`,
        [coverCapsuleId],
      );
      await harness.ownerPool.query(
        `UPDATE capsule_recipients SET user_id = $2, delivered_at = now() WHERE capsule_id = $1`,
        [coverCapsuleId, rows[0].id],
      );

      const res = await request(app.getHttpServer())
        .get('/api/v1/me/received-capsules')
        .query({ limit: 100 })
        .set('Authorization', `Bearer ${strangerToken}`)
        .expect(200);
      const item = res.body.items.find((i: { id: string }) => i.id === coverCapsuleId);
      expect(keyOf(item.coverUrl)).toBe(keys['video.poster']);
      expect(keyOf(item.coverThumbUrl)).toBe(keys['video.thumb']);
    });
  });

  // ── registering a phone for push (BE-31) ────────────────────────────────

  describe('devices', () => {
    const PHONE = 'fcm-registration-token-0123456789abcdef';

    const register = (as: string, body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post('/api/v1/me/devices')
        .set('Authorization', `Bearer ${as}`)
        .send(body);

    it('registers a phone, and the same token again is the same row', async () => {
      const first = await register(token, {
        token: PHONE,
        pushProvider: 'fcm',
        platform: 'android',
        appVersion: '1.4.0',
      }).expect(201);
      const again = await register(token, {
        token: PHONE,
        pushProvider: 'fcm',
        platform: 'android',
        appVersion: '1.5.0',
      }).expect(201);

      expect(again.body.id).toBe(first.body.id);
      const { rows } = await harness.ownerPool.query<{ app_version: string }>(
        `SELECT app_version FROM devices WHERE id = $1`,
        [first.body.id],
      );
      expect(rows[0].app_version).toBe('1.5.0');
    });

    it('a phone signed into another account moves to it', async () => {
      const mine = await register(token, { token: PHONE, pushProvider: 'fcm', platform: 'android' })
        .expect(201);
      const theirs = await register(strangerToken, {
        token: PHONE,
        pushProvider: 'fcm',
        platform: 'android',
      }).expect(201);
      expect(theirs.body.id).toBe(mine.body.id);

      const { rows } = await harness.ownerPool.query<{ email: string }>(
        `SELECT u.email FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = $1`,
        [mine.body.id],
      );
      expect(rows[0].email).toBe(STRANGER);

      // The previous account can no longer remove what is not theirs.
      await request(app.getHttpServer())
        .delete(`/api/v1/me/devices/${mine.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      await request(app.getHttpServer())
        .delete(`/api/v1/me/devices/${mine.body.id}`)
        .set('Authorization', `Bearer ${strangerToken}`)
        .expect(204);
    });

    it('refuses apns on android and a missing token', async () => {
      await register(token, { token: PHONE, pushProvider: 'apns', platform: 'android' }).expect(400);
      await register(token, { pushProvider: 'fcm', platform: 'android' }).expect(400);
    });

    it('needs a session', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/me/devices')
        .send({ token: PHONE, pushProvider: 'fcm', platform: 'android' })
        .expect(401);
    });
  });
});
