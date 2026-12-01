import { Test, type TestingModule } from '@nestjs/testing';
import type { Pool } from 'pg';

import { NotificationSweeps } from '../src/worker/notifications/notification-sweeps.service.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { WorkerService } from '../src/worker/worker.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Notification producers (BE-15): the worker fills the notification centre.
 *
 * The three checks from the ticket, plus the rules that make them safe to run
 * every few seconds: once per thing, the user's switches, quiet hours.
 *
 * Needs TEST_WORKER_DATABASE_URL (mm_worker on mm_test), like worker.e2e-spec.
 */

const OWNER = '01900000-0000-7000-8000-00000000bb01';
const VAULT = '01900000-0000-7000-8000-0000000bbbb1';

type NotificationRow = {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  deep_link: string | null;
  dedupe_key: string;
  pending_channels: string[];
  channels_sent: Record<string, unknown> | null;
  send_after: Date;
};

describe('notification producers (BE-15)', () => {
  let harness: Harness;
  let ownerPool: Pool;
  let app: TestingModule;
  let worker: WorkerService;
  let sweeps: NotificationSweeps;

  async function notificationsOf(type: string): Promise<NotificationRow[]> {
    const { rows } = await ownerPool.query<NotificationRow>(
      `SELECT id, type, payload, deep_link, dedupe_key, pending_channels, channels_sent, send_after
         FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at`,
      [OWNER, type],
    );
    return rows;
  }

  /**
   * A person in Emma's address book. `dateSql` is a SQL expression for their
   * birthday or anniversary, relative to the UTC date, written by this file.
   */
  async function member(
    name: string,
    nickname: string | null,
    date?: { column: 'birthday' | 'anniversary'; sql: string },
  ): Promise<string> {
    const { rows } = await ownerPool.query<{ id: string }>(
      `INSERT INTO members (id, owner_id, name, nickname, birthday, anniversary)
       VALUES (uuid_generate_v7(), $1, $2, $3,
               ${date?.column === 'birthday' ? date.sql : 'NULL'},
               ${date?.column === 'anniversary' ? date.sql : 'NULL'})
       RETURNING id`,
      [OWNER, name, nickname],
    );
    return rows[0].id;
  }

  /** A sealed, due capsule to one recipient who is a person in the address book. */
  async function sealTo(memberId: string | null, channel = 'email', title = 'For your birthday') {
    const { rows } = await ownerPool.query<{ id: string }>(
      `INSERT INTO capsules (id, vault_id, owner_id, title, state, unlock_kind, unlock_at, unlock_timezone, sealed_at)
       VALUES (uuid_generate_v7(), $1, $2, $3, 'sealed', 'datetime', now() - interval '5 minutes', 'UTC', now())
       RETURNING id`,
      [VAULT, OWNER, title],
    );
    const capsuleId = rows[0].id;

    const recipient = await ownerPool.query<{ id: string }>(
      `INSERT INTO capsule_recipients (id, capsule_id, vault_id, member_id, name, email, preferred_channel, access_token_hash)
       VALUES (uuid_generate_v7(), $1::uuid, $2, $3, 'Linda Carter', 'linda@example.com', $4,
               encode(sha256(($1::uuid)::text::bytea), 'hex'))
       RETURNING id`,
      [capsuleId, VAULT, memberId, channel],
    );

    await ownerPool.query(
      `INSERT INTO scheduled_jobs (id, kind, run_at, payload)
       VALUES (uuid_generate_v7(), 'capsule_delivery', now() - interval '1 minute', $1)`,
      [JSON.stringify({ capsuleId })],
    );

    return { capsuleId, recipientId: recipient.rows[0].id };
  }

  beforeAll(async () => {
    harness = await connect();
    ownerPool = harness.ownerPool;
    await resetDatabase(ownerPool);

    // UTC, so "today" in these tests is the database's UTC date.
    await ownerPool.query(
      `INSERT INTO users (id, email, name, timezone) VALUES ($1, 'emma@example.com', 'Emma', 'UTC')`,
      [OWNER],
    );
    await ownerPool.query(`INSERT INTO vaults (id, owner_id, name) VALUES ($1, $2, 'Family')`, [VAULT, OWNER]);
    await ownerPool.query(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [
      VAULT,
      OWNER,
    ]);

    app = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    await app.init();
    worker = app.get(WorkerService);
    sweeps = app.get(NotificationSweeps);
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(ownerPool);
    await disconnect(harness);
  });

  // ── 1 · capsule_delivered ─────────────────────────────────────────────────

  let mom: string;
  let delivered: { capsuleId: string; recipientId: string };

  it('writes capsule_delivered when a capsule to a person is delivered', async () => {
    mom = await member('Linda Carter', 'Mom');
    delivered = await sealTo(mom);

    await worker.tick();

    const rows = await notificationsOf('capsule_delivered');
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({
      title: 'Delivered to Mom by email',
      body: '"For your birthday" has arrived.',
      memberId: mom,
      actorName: 'Mom',
      capsuleId: delivered.capsuleId,
      channel: 'email',
    });
    expect(rows[0].deep_link).toBe(`mm://capsules/${delivered.capsuleId}`);
    // Push waits for PHASE-07; the row does not.
    expect(rows[0].pending_channels).toEqual(['push']);
  });

  it('notes the fallback when another channel failed first', async () => {
    const dad = await member('Raj Carter', 'Dad');
    const seeded = await sealTo(dad);

    // An earlier SMS attempt that did not go through.
    await ownerPool.query(
      `INSERT INTO delivery_attempts (id, capsule_id, recipient_id, channel, attempt_no, provider, status, error_code)
       VALUES (uuid_generate_v7(), $1, $2, 'sms', 1, 'pending', 'failed', 'channel_not_implemented')`,
      [seeded.capsuleId, seeded.recipientId],
    );

    await worker.tick();

    const row = (await notificationsOf('capsule_delivered')).find(
      (n) => n.payload.capsuleId === seeded.capsuleId,
    );
    expect(row?.payload.title).toBe('Delivered to Dad by email');
    expect(row?.payload.body).toBe("Text didn't go through, we switched automatically.");
    expect(row?.payload.fallbackFrom).toBe('sms');
  });

  // ── capsule_failed ────────────────────────────────────────────────────────

  it('writes capsule_failed once, however many days the retries take', async () => {
    const seeded = await sealTo(null, 'sms', 'Eighteen');

    await worker.tick();
    await ownerPool.query(
      `UPDATE scheduled_jobs SET state = 'pending', run_at = now() - interval '1 minute'
        WHERE payload ->> 'capsuleId' = $1`,
      [seeded.capsuleId],
    );
    await worker.tick();

    const rows = (await notificationsOf('capsule_failed')).filter((n) => n.payload.capsuleId === seeded.capsuleId);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.title).toBe("Couldn't deliver to Linda Carter by text");
    expect(rows[0].payload.final).toBe(false);
  });

  it('emails capsule_failed, and records it in channels_sent', async () => {
    const [row] = await notificationsOf('capsule_failed');

    // The dispatcher ran in the same tick: email gone out, push still waiting.
    expect(row.pending_channels).toEqual(['push']);
    expect(typeof row.channels_sent?.email).toBe('string');
  });

  // ── 2 · capsule_reply ─────────────────────────────────────────────────────

  it('writes capsule_reply with the person when the recipient replies', async () => {
    const { rows: r } = await ownerPool.query<{ access_token_hash: string }>(
      'SELECT access_token_hash FROM capsule_recipients WHERE id = $1',
      [delivered.recipientId],
    );
    await ownerPool.query('SELECT app_post_reply($1, $2)', [r[0].access_token_hash, 'Best birthday surprise ever!']);

    await worker.tick();
    await worker.tick();

    const rows = await notificationsOf('capsule_reply');
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({
      title: 'Mom replied to "For your birthday"',
      body: 'Best birthday surprise ever!',
      memberId: mom,
      capsuleId: delivered.capsuleId,
    });

    const { rows: replies } = await ownerPool.query<{ notified_at: Date | null }>(
      'SELECT notified_at FROM capsule_replies WHERE capsule_id = $1',
      [delivered.capsuleId],
    );
    expect(replies[0].notified_at).not.toBeNull();
  });

  it('respects a switched-off channel', async () => {
    await ownerPool.query(
      `INSERT INTO notification_preferences (user_id, type, push_enabled) VALUES ($1, 'capsule_reply', false)`,
      [OWNER],
    );
    const { rows: r } = await ownerPool.query<{ access_token_hash: string }>(
      'SELECT access_token_hash FROM capsule_recipients WHERE id = $1',
      [delivered.recipientId],
    );
    await ownerPool.query('SELECT app_post_reply($1, $2)', [r[0].access_token_hash, 'And again']);

    await worker.tick();

    const rows = await notificationsOf('capsule_reply');
    expect(rows).toHaveLength(2);
    // In the centre, but nothing outbound.
    expect(rows[1].pending_channels).toEqual([]);
  });

  // ── 3 · occasion_reminder ─────────────────────────────────────────────────

  it('writes one occasion_reminder for a birthday 6 days away, not one per run', async () => {
    const dad = await member('Arjun Shah', 'Papa', {
      column: 'birthday',
      sql: "((now() AT TIME ZONE 'UTC')::date + 6 - interval '60 years')::date",
    });

    for (let i = 0; i < 3; i++) {
      sweeps.forceOccasionSweep();
      await worker.tick();
    }

    const rows = (await notificationsOf('occasion_reminder')).filter((n) => n.payload.memberId === dad);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({
      title: 'Papa turns 60 in 6 days',
      occasion: 'birthday',
      daysLeft: 6,
      turns: 60,
    });
    expect(rows[0].deep_link).toBe(`mm://people/${dad}`);
  });

  it('holds push until the end of quiet hours', async () => {
    // A window around the current UTC hour, so "now" is always inside it.
    const hour = new Date().getUTCHours();
    const start = `${String((hour + 23) % 24).padStart(2, '0')}:00`;
    const end = `${String((hour + 2) % 24).padStart(2, '0')}:00`;
    await ownerPool.query(
      `INSERT INTO notification_preferences (user_id, type, quiet_hours_start, quiet_hours_end)
       VALUES ($1, 'occasion_reminder', $2, $3)`,
      [OWNER, start, end],
    );

    const sis = await member('Priya Shah', 'Priya', {
      column: 'anniversary',
      sql: "((now() AT TIME ZONE 'UTC')::date - interval '10 years')::date",
    });
    sweeps.forceOccasionSweep();
    await worker.tick();

    const [row] = (await notificationsOf('occasion_reminder')).filter((n) => n.payload.memberId === sis);
    expect(row.payload.title).toBe("Priya's 10th anniversary is today");
    // The row is written now; the push waits for the quiet hours to end.
    expect(row.send_after.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
  });

  it('fires a reminder set on an event once, and records the year', async () => {
    const { rows: e } = await ownerPool.query<{ id: string }>(
      `INSERT INTO events (id, owner_id, title, type, event_date, recurrence)
       VALUES (uuid_generate_v7(), $1, 'Diwali', 'festival', (now() AT TIME ZONE 'UTC')::date + 3, 'none')
       RETURNING id`,
      [OWNER],
    );
    const { rows: r } = await ownerPool.query<{ id: string }>(
      `INSERT INTO event_reminders (id, event_id, offset_days, channels)
       VALUES (uuid_generate_v7(), $1, 7, ARRAY['push','email']) RETURNING id`,
      [e[0].id],
    );

    sweeps.forceOccasionSweep();
    await worker.tick();
    sweeps.forceOccasionSweep();
    await worker.tick();

    const rows = (await notificationsOf('occasion_reminder')).filter((n) => n.payload.eventId === e[0].id);
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.title).toBe('Diwali is in 3 days');
    expect(rows[0].deep_link).toBe(`mm://events/${e[0].id}`);

    const { rows: fired } = await ownerPool.query<{ last_fired_for_year: number | null }>(
      'SELECT last_fired_for_year FROM event_reminders WHERE id = $1',
      [r[0].id],
    );
    expect(fired[0].last_fired_for_year).not.toBeNull();
  });

  // ── the database's side of it ─────────────────────────────────────────────

  it('lets the worker change only the delivery bookkeeping', async () => {
    const { rows } = await ownerPool.query<{ ok: boolean }>(
      `SELECT has_column_privilege('mm_worker', 'notifications', 'payload', 'UPDATE') AS ok`,
    );
    expect(rows[0].ok).toBe(false);

    const { rows: app } = await ownerPool.query<{ ok: boolean }>(
      `SELECT has_column_privilege('mm_app', 'notifications', 'pending_channels', 'UPDATE') AS ok`,
    );
    expect(app[0].ok).toBe(false);
  });
});
