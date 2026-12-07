import { Test, type TestingModule } from '@nestjs/testing';
import type { Pool } from 'pg';

import { hashToken } from '../src/auth/tokens.js';
import { DeliveryGateway, type DeliveryMessage } from '../src/worker/delivery.gateway.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { JobQueueService } from '../src/worker/job-queue.service.js';
import { WorkerService } from '../src/worker/worker.service.js';
import { PushService, type PushMessage, type PushOutcome } from '../src/worker/push/push.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * The delivery engine.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  Of the two ways this can fail, only one is recoverable.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A capsule delivered late can be apologised for. A capsule delivered **twice**
 * — a second copy of a message from somebody's dead father — cannot. These
 * tests are mostly about the second.
 *
 * They drive `tick()` directly rather than starting the loop, so each one
 * exercises exactly one pass instead of racing a timer.
 */

const OWNER = '01900000-0000-7000-8000-00000000aa01';
const VAULT = '01900000-0000-7000-8000-0000000aaaa1';

describe('the delivery engine', () => {
  let harness: Harness;
  let ownerPool: Pool;
  let app: TestingModule;
  let worker: WorkerService;
  let queue: JobQueueService;

  let capsuleId: string;
  let jobId: string;

  /** Every message the gateway was asked to send, in order. */
  const sent: DeliveryMessage[] = [];

  /** The raw token in the most recent message to a capsule's recipients. */
  function lastTokenFor(capsule: string): string {
    const message = sent.filter((m) => m.capsuleId === capsule).at(-1);
    if (!message) throw new Error(`nothing was sent for ${capsule}`);
    return message.link.split('/').at(-1)!;
  }

  async function recipientOf(capsule: string) {
    const { rows } = await ownerPool.query<{
      access_token_hash: string;
      token_version: number;
    }>(
      'SELECT access_token_hash, token_version FROM capsule_recipients WHERE capsule_id = $1',
      [capsule],
    );
    return rows[0];
  }

  /** A sealed capsule, one recipient, one due job. */
  async function seedCapsule(options: {
    channel?: string;
    unlockAt?: string;
    state?: string;
    email?: string;
  } = {}) {
    const channel = options.channel ?? 'email';
    const unlockAt = options.unlockAt ?? "now() - interval '5 minutes'";
    const state = options.state ?? 'sealed';

    const { rows } = await ownerPool.query<{ id: string }>(
      `INSERT INTO capsules (id, vault_id, owner_id, title, state, unlock_kind, unlock_at, unlock_timezone, sealed_at)
       VALUES (uuid_generate_v7(), $1, $2, 'For her eighteenth', $3, 'datetime', ${unlockAt}, 'Asia/Kolkata', now())
       RETURNING id`,
      [VAULT, OWNER, state],
    );
    const capsule = rows[0].id;

    await ownerPool.query(
      `INSERT INTO capsule_recipients (id, capsule_id, vault_id, name, email, preferred_channel, access_token_hash)
       VALUES (uuid_generate_v7(), $1::uuid, $2::uuid, 'Aaji', $4, $3,
               encode(sha256(($1::uuid)::text::bytea),'hex'))`,
      [capsule, VAULT, channel, options.email ?? 'aaji@example.com'],
    );

    const job = await ownerPool.query<{ id: string }>(
      `INSERT INTO scheduled_jobs (id, kind, run_at, payload)
       VALUES (uuid_generate_v7(), 'capsule_delivery', now() - interval '1 minute', $1)
       RETURNING id`,
      [JSON.stringify({ capsuleId: capsule })],
    );

    return { capsuleId: capsule, jobId: job.rows[0].id };
  }

  beforeAll(async () => {
    harness = await connect();
    ownerPool = harness.ownerPool;
    await resetDatabase(ownerPool);

    await ownerPool.query(
      `INSERT INTO users (id, email, name) VALUES ($1, 'a@example.com', 'Aarav')`,
      [OWNER],
    );
    await ownerPool.query(
      `INSERT INTO vaults (id, owner_id, name) VALUES ($1, $2, 'Family')`,
      [VAULT, OWNER],
    );
    await ownerPool.query(
      `INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [VAULT, OWNER],
    );

    app = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    await app.init();

    worker = app.get(WorkerService);
    queue = app.get(JobQueueService);

    // Record what goes out without changing it: the dev gateway still decides
    // the outcome, so the engine is exercised exactly as it runs locally.
    const gateway = app.get(DeliveryGateway);
    const send = gateway.send.bind(gateway);
    gateway.send = async (message) => {
      sent.push(message);
      return send(message);
    };
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(ownerPool);
    await disconnect(harness);
  });

  // ── the happy path ────────────────────────────────────────────────────────

  it('claims a due job and delivers the capsule', async () => {
    ({ capsuleId, jobId } = await seedCapsule());

    const worked = await worker.tick();
    expect(worked).toBe(true);

    const { rows } = await ownerPool.query<{ state: string; delivered_at: Date | null }>(
      'SELECT state, delivered_at FROM capsules WHERE id = $1',
      [capsuleId],
    );

    // The promise is kept. Before this commit nothing in the system could do
    // this — the role and the policies existed, and no process used them.
    expect(rows[0].state).toBe('delivered');
    expect(rows[0].delivered_at).not.toBeNull();
  });

  it('records the attempt, with a provider and a message id', async () => {
    const { rows } = await ownerPool.query<{
      status: string;
      provider: string;
      provider_message_id: string | null;
      attempt_no: number;
    }>('SELECT status, provider, provider_message_id, attempt_no FROM delivery_attempts WHERE capsule_id = $1', [
      capsuleId,
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('delivered');
    // The suite clears every mail transport (setup-env), so the gateway logs
    // instead of sending and the attempt says so. With ZeptoMail configured
    // this is 'zeptomail' (BE-23).
    expect(rows[0].provider).toBe('console');
    expect(rows[0].provider_message_id).toBeTruthy();
    expect(rows[0].attempt_no).toBe(1);
  });

  it('marks the job completed and releases the lease', async () => {
    const { rows } = await ownerPool.query<{
      state: string;
      locked_by: string | null;
      completed_at: Date | null;
    }>('SELECT state, locked_by, completed_at FROM scheduled_jobs WHERE id = $1', [jobId]);

    expect(rows[0].state).toBe('completed');
    expect(rows[0].locked_by).toBeNull();
    expect(rows[0].completed_at).not.toBeNull();
  });

  it('writes a system audit row for the delivery', async () => {
    const { rows } = await ownerPool.query<{ action: string; actor_type: string }>(
      `SELECT action, actor_type FROM audit_logs WHERE resource_id = $1`,
      [capsuleId],
    );

    expect(rows[0].actor_type).toBe('system');
    expect(rows[0].action).toBe('capsule.delivered');
  });

  // ── the link ──────────────────────────────────────────────────────────────

  it('sends a link carrying the token the database now holds', async () => {
    const token = lastTokenFor(capsuleId);
    const recipient = await recipientOf(capsuleId);

    expect(sent.find((m) => m.capsuleId === capsuleId)!.link).toMatch(
      /\/open\/[A-Za-z0-9_-]{43}$/,
    );

    // Only the digest is stored; the raw value lives in the message alone.
    expect(recipient.access_token_hash).toBe(hashToken(token));
    expect(recipient.access_token_hash).not.toBe(token);

    // Minted at delivery, so the version moved past the one set at creation.
    expect(recipient.token_version).toBe(2);
  });

  it('revokes whatever hash the recipient held before delivery', async () => {
    const recipient = await recipientOf(capsuleId);

    // seedCapsule wrote sha256(capsuleId). Anybody holding that value before
    // the capsule arrived now holds nothing.
    const { rows } = await ownerPool.query<{ seeded: string }>(
      `SELECT encode(sha256(($1::uuid)::text::bytea),'hex') AS seeded`,
      [capsuleId],
    );
    expect(recipient.access_token_hash).not.toBe(rows[0].seeded);
  });

  // ── the failure that must never happen ────────────────────────────────────

  it('does not send twice when the same job is replayed', async () => {
    // A worker that crashed after sending but before completing would leave
    // the job claimable again. Simulate exactly that.
    await ownerPool.query(
      `UPDATE scheduled_jobs SET state = 'pending', locked_by = NULL, locked_until = NULL,
              completed_at = NULL, run_at = now() - interval '1 minute'
        WHERE id = $1`,
      [jobId],
    );

    await worker.tick();

    const { rows } = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM delivery_attempts WHERE capsule_id = $1',
      [capsuleId],
    );

    // Still ONE attempt. The recipient was already marked delivered, so the
    // handler skipped them — and had it not, ux_attempt_idempotent would have
    // refused the duplicate reservation.
    expect(Number(rows[0].count)).toBe(1);
  });

  it('refuses a duplicate attempt row even when forced', async () => {
    const attempt = ownerPool.query(
      `INSERT INTO delivery_attempts (id, capsule_id, recipient_id, channel, attempt_no, provider, status)
       SELECT uuid_generate_v7(), capsule_id, recipient_id, channel, attempt_no, provider, status
         FROM delivery_attempts WHERE capsule_id = $1`,
      [capsuleId],
    );

    await expect(attempt).rejects.toMatchObject({ code: '23505' });
  });

  it('the delivered link opens the capsule', async () => {
    // After the replay tests on purpose: opening moves the capsule to
    // `opened`, which the worker's policies no longer see.
    const { rows } = await ownerPool.query<{ capsule: { title: string } | null }>(
      'SELECT app_open_capsule($1) AS capsule',
      [hashToken(lastTokenFor(capsuleId))],
    );

    // The round trip: seal → deliver → the recipient follows the link.
    expect(rows[0].capsule?.title).toBe('For her eighteenth');
  });

  // ── retries, in days ──────────────────────────────────────────────────────

  it('retries a failed channel tomorrow, not in a minute', async () => {
    const seeded = await seedCapsule({ channel: 'sms' });

    await worker.tick();

    const { rows } = await ownerPool.query<{
      state: string;
      attempts: number;
      run_at: Date;
      last_error: string | null;
    }>('SELECT state, attempts, run_at, last_error FROM scheduled_jobs WHERE id = $1', [
      seeded.jobId,
    ]);

    expect(rows[0].state).toBe('pending');
    expect(rows[0].attempts).toBe(1);
    expect(rows[0].last_error).toMatch(/failed/i);

    // A capsule has waited twenty years; it can wait another day for a mail
    // server. Retrying in a minute would burn the budget on an outage that
    // resolves itself overnight.
    const hoursAway = (rows[0].run_at.getTime() - Date.now()) / 3_600_000;
    expect(hoursAway).toBeGreaterThan(20);

    const { rows: capsule } = await ownerPool.query<{ state: string }>(
      'SELECT state FROM capsules WHERE id = $1',
      [seeded.capsuleId],
    );
    // Visibly undelivered, not quietly marked done.
    expect(capsule[0].state).toBe('delivering');
  });

  it('mints a new link for every retry, and the last one stops working', async () => {
    const seeded = await seedCapsule({ channel: 'sms' });

    await worker.tick();
    const first = lastTokenFor(seeded.capsuleId);

    await ownerPool.query(
      `UPDATE scheduled_jobs SET state = 'pending', run_at = now() - interval '1 minute' WHERE id = $1`,
      [seeded.jobId],
    );
    await worker.tick();
    const second = lastTokenFor(seeded.capsuleId);

    const recipient = await recipientOf(seeded.capsuleId);

    expect(second).not.toBe(first);
    expect(recipient.access_token_hash).toBe(hashToken(second));
    expect(recipient.token_version).toBe(3);
  });

  it('gives up after five attempts and goes dead, not round again', async () => {
    const seeded = await seedCapsule({ channel: 'whatsapp' });

    for (let i = 0; i < 5; i++) {
      await ownerPool.query(
        `UPDATE scheduled_jobs SET state='pending', run_at = now() - interval '1 minute' WHERE id = $1`,
        [seeded.jobId],
      );
      await worker.tick();
    }

    const { rows } = await ownerPool.query<{ state: string; attempts: number }>(
      'SELECT state, attempts FROM scheduled_jobs WHERE id = $1',
      [seeded.jobId],
    );

    // `dead` is terminal and needs a person. For a capsule delivery that is a
    // Sev-0, and the console counts it as one.
    expect(rows[0].state).toBe('dead');
    expect(rows[0].attempts).toBe(5);
  });

  // ── the reaper ────────────────────────────────────────────────────────────

  it('returns a job abandoned by a dead worker', async () => {
    const seeded = await seedCapsule();

    await ownerPool.query(
      `UPDATE scheduled_jobs
          SET state = 'running', locked_by = 'worker-that-died',
              locked_until = now() - interval '1 minute', attempts = 1
        WHERE id = $1`,
      [seeded.jobId],
    );

    const reaped = await queue.reap();
    expect(reaped).toBeGreaterThanOrEqual(1);

    const { rows } = await ownerPool.query<{
      state: string;
      locked_by: string | null;
      attempts: number;
    }>('SELECT state, locked_by, attempts FROM scheduled_jobs WHERE id = $1', [
      seeded.jobId,
    ]);

    expect(rows[0].state).toBe('pending');
    expect(rows[0].locked_by).toBeNull();

    // The attempt count is NOT incremented. The job was abandoned, not tried,
    // and charging it an attempt would spend the retry budget on a crash.
    expect(rows[0].attempts).toBe(1);
  });

  it('leaves a live lease alone', async () => {
    const seeded = await seedCapsule();

    await ownerPool.query(
      `UPDATE scheduled_jobs
          SET state = 'running', locked_by = 'worker-still-working',
              locked_until = now() + interval '5 minutes'
        WHERE id = $1`,
      [seeded.jobId],
    );

    await queue.reap();

    const { rows } = await ownerPool.query<{ locked_by: string | null }>(
      'SELECT locked_by FROM scheduled_jobs WHERE id = $1',
      [seeded.jobId],
    );

    // Reaping a job somebody is still working on is how you get two workers
    // sending the same capsule.
    expect(rows[0].locked_by).toBe('worker-still-working');
  });

  // ── claiming ──────────────────────────────────────────────────────────────

  it('never hands the same job to two workers', async () => {
    const seeded = await seedCapsule();

    const [first, second] = await Promise.all([
      queue.claim('capsule_delivery'),
      queue.claim('capsule_delivery'),
    ]);

    const ids = [...first, ...second].map((j) => j.id);
    const mine = ids.filter((id) => id === seeded.jobId);

    // FOR UPDATE SKIP LOCKED. Two concurrent claims, and the job appears in
    // exactly one of them — the guarantee the whole engine rests on.
    expect(mine).toHaveLength(1);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('will not claim a job that is not due yet', async () => {
    const { rows } = await ownerPool.query<{ id: string }>(
      `INSERT INTO scheduled_jobs (id, kind, run_at, payload)
       VALUES (uuid_generate_v7(), 'capsule_delivery', now() + interval '1 day', '{}'::jsonb)
       RETURNING id`,
    );

    const claimed = await queue.claim('capsule_delivery');
    expect(claimed.map((j) => j.id)).not.toContain(rows[0].id);
  });

  // ── the edges ─────────────────────────────────────────────────────────────

  it('completes without sending when the capsule was cancelled', async () => {
    const seeded = await seedCapsule({ state: 'cancelled' });

    await worker.tick();

    const { rows } = await ownerPool.query<{ state: string }>(
      'SELECT state FROM scheduled_jobs WHERE id = $1',
      [seeded.jobId],
    );
    expect(rows[0].state).toBe('completed');

    const { rows: attempts } = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM delivery_attempts WHERE capsule_id = $1',
      [seeded.capsuleId],
    );

    // A withdrawn promise is not a failed delivery. Nothing was sent and
    // nothing is retried.
    expect(Number(attempts[0].count)).toBe(0);
  });

  it('refuses to deliver a capsule whose unlock is still in the future', async () => {
    const seeded = await seedCapsule({ unlockAt: "now() + interval '2 days'" });

    await worker.tick();

    const { rows } = await ownerPool.query<{ state: string; last_error: string }>(
      'SELECT state, last_error FROM scheduled_jobs WHERE id = $1',
      [seeded.jobId],
    );

    expect(rows[0].last_error).toMatch(/future/i);

    const { rows: capsule } = await ownerPool.query<{ state: string }>(
      'SELECT state FROM capsules WHERE id = $1',
      [seeded.capsuleId],
    );
    expect(capsule[0].state).not.toBe('delivered');
  });

  // ── a recipient who has the app (BE-30, BE-31) ──────────────────────────

  describe('push to a matched recipient', () => {
    const MATCHED = '01900000-0000-7000-8000-00000000bb01';
    const UNVERIFIED = '01900000-0000-7000-8000-00000000bb02';

    /** What FCM was asked to send, and what it will answer next. */
    const pushed: { token: string; message: PushMessage }[] = [];
    let answer: PushOutcome = 'sent';

    beforeAll(async () => {
      await ownerPool.query(
        `INSERT INTO users (id, email, name, email_verified_at)
         VALUES ($1, 'kiran.app@example.com', 'Kiran', now()),
                ($2, 'not.proved@example.com', 'Nobody', NULL)`,
        [MATCHED, UNVERIFIED],
      );
      await ownerPool.query(
        `INSERT INTO devices (id, user_id, device_token, push_provider, platform)
         VALUES (uuid_generate_v7(), $1, 'fcm-token-kiran-0000000001', 'fcm', 'android'),
                (uuid_generate_v7(), $2, 'fcm-token-nobody-000000001', 'fcm', 'android')`,
        [MATCHED, UNVERIFIED],
      );

      // Stand in for Firebase; the rest of PushService runs as it does live.
      const push = app.get(PushService);
      push.sendFcm = async (token, message) => {
        pushed.push({ token, message });
        return answer;
      };
    });

    it('links the recipient at delivery and pushes the in-app route, nothing else', async () => {
      const seeded = await seedCapsule({ email: 'kiran.app@example.com' });
      await worker.tick();

      const { rows } = await ownerPool.query<{ user_id: string | null }>(
        'SELECT user_id FROM capsule_recipients WHERE capsule_id = $1',
        [seeded.capsuleId],
      );
      expect(rows[0].user_id).toBe(MATCHED);

      const mine = pushed.filter((p) => p.message.link.endsWith(seeded.capsuleId));
      expect(mine).toHaveLength(1);
      expect(mine[0].token).toBe('fcm-token-kiran-0000000001');
      expect(mine[0].message.link).toBe(`mm://received-capsules/${seeded.capsuleId}`);

      // Never the link token, the title or the note.
      const text = JSON.stringify(mine[0].message);
      expect(text).not.toContain(lastTokenFor(seeded.capsuleId));
      expect(text).not.toContain('For her eighteenth');

      const { rows: device } = await ownerPool.query<{ failure_count: number; last_success_at: Date | null }>(
        `SELECT failure_count, last_success_at FROM devices WHERE user_id = $1`,
        [MATCHED],
      );
      expect(device[0].last_success_at).not.toBeNull();
    });

    it('an unverified address is not matched and gets no push', async () => {
      const before = pushed.length;
      const seeded = await seedCapsule({ email: 'not.proved@example.com' });
      await worker.tick();

      const { rows } = await ownerPool.query<{ user_id: string | null; state: string }>(
        `SELECT r.user_id, c.state FROM capsule_recipients r JOIN capsules c ON c.id = r.capsule_id
          WHERE r.capsule_id = $1`,
        [seeded.capsuleId],
      );
      expect(rows[0].state).toBe('delivered');
      expect(rows[0].user_id).toBeNull();
      expect(pushed.length).toBe(before);
    });

    it('a push that fails changes nothing about delivery', async () => {
      answer = 'failed';
      const seeded = await seedCapsule({ email: 'kiran.app@example.com' });
      await worker.tick();

      const { rows } = await ownerPool.query<{ state: string }>(
        'SELECT state FROM capsules WHERE id = $1',
        [seeded.capsuleId],
      );
      expect(rows[0].state).toBe('delivered');

      const { rows: job } = await ownerPool.query<{ state: string }>(
        'SELECT state FROM scheduled_jobs WHERE id = $1',
        [seeded.jobId],
      );
      expect(job[0].state).toBe('completed');

      const { rows: device } = await ownerPool.query<{ failure_count: number }>(
        `SELECT failure_count FROM devices WHERE user_id = $1`,
        [MATCHED],
      );
      expect(device[0].failure_count).toBe(1);
    });

    it('forgets a token the provider says is dead', async () => {
      answer = 'dead';
      await seedCapsule({ email: 'kiran.app@example.com' });
      await worker.tick();

      const { rows } = await ownerPool.query(`SELECT id FROM devices WHERE user_id = $1`, [MATCHED]);
      expect(rows).toHaveLength(0);
      answer = 'sent';
    });
  });
});
