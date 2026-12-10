import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { generateSessionToken, hashToken } from '../auth/tokens.js';
import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { sqlstate, translatingPgErrors } from '../common/pg-errors.js';
import { ActorContext } from '../db/actor-context.js';
import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import { loadCovers, signCover } from './capsule-cover.js';
import type {
  AddRecipientDto,
  AttachMemoriesDto,
  CreateCapsuleDto,
  ListRepliesDto,
  UpdateCapsuleDto,
} from './capsules.dto.js';

type ReplyRow = {
  id: string;
  body: string | null;
  created_at: Date | string;
  recipient_id: string;
  recipient_name: string;
  recipient_member_id: string | null;
  media_id: string | null;
  media_kind: 'image' | 'video' | 'audio' | null;
  media_mime: string | null;
  storage_key: string | null;
  thumb_key: string | null;
};

/** One asset as `app_open_capsule` returns it: storage keys, not URLs. */
type OpenedMediaRow = {
  id: string;
  kind: 'image' | 'video' | 'audio';
  mime: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  blurhash: string | null;
  storageKey: string;
  thumbKey: string | null;
  previewKey: string | null;
  posterKey: string | null;
};

type OpenedMemoryRow = {
  id: string;
  title: string | null;
  note: string | null;
  occurredAt: string;
  occurredPrecision: string;
  coverMediaId: string | null;
  media: OpenedMediaRow[];
};

/** What `app_open_capsule` (migration 0027) returns. Never sent as-is. */
type OpenedCapsuleRow = {
  id: string;
  title: string | null;
  note: string | null;
  from: string | null;
  fromAvatarKey: string | null;
  unlockAt: string | null;
  deliveredAt: string | null;
  firstOpenedAt: string | null;
  memories: OpenedMemoryRow[];
};

/**
 * Capsules — a message sealed today and opened on a date that may be twenty
 * years away.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  Everything else in this API is storage. This is the part that has to still
 *  work in 2046.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * As in the archive service, read these queries for what is NOT in them: no
 * ownership comparison, no membership check. Row-level security decides, and
 * a handler repeating the rule would be stating it in a second place where it
 * could later disagree with the first.
 */
@Injectable()
export class CapsulesService {
  private readonly logger = new Logger(CapsulesService.name);

  /**
   * How long after sealing the sender may still change their mind.
   *
   * Short on purpose. The grace window is for "I spelled her name wrong", not
   * for second thoughts — a promise you can rewrite for a week is not a
   * promise, and the whole value of a sealed capsule is that it cannot be
   * quietly revised later. Cancelling outright remains possible; editing does
   * not, which is the distinction that matters.
   */
  private static readonly SEAL_GRACE_MINUTES = 15;

  /**
   * How many replies a capsule has, for its sender only (BE-25).
   *
   * NULL for any other vault member. RLS (0028) would already count zero for
   * them; the CASE makes it "not yours to know" rather than "nobody replied".
   */
  private readonly replyCountSql = sql`
    CASE WHEN app_owns_capsule(c.id)
         THEN (SELECT count(*) FROM capsule_replies q WHERE q.capsule_id = c.id)
    END AS reply_count`;

  /**
   * How long a signed media URL on the open page lives.
   *
   * Longer than the app's five minutes, because a recipient may sit with a
   * capsule (a long video, a slow connection) and the page has no session to
   * quietly refresh. Short enough that a URL copied out of the page or
   * forwarded on stops working the same day: the token is the credential, the
   * URL is not. The page re-calls `GET /open/:token` for fresh ones.
   */
  private static readonly OPEN_URL_TTL_SECONDS = 60 * 60;

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
  ) {}

  async create(vaultId: string, body: CreateCapsuleDto) {
    const actor = ActorContext.userId();

    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        if (body.unlockKind === 'milestone' && body.milestoneMemberId) {
          await this.assertMilestoneBirthday(tx, body.milestoneMemberId);
        }

        const created = await tx.execute<{ id: string; state: string }>(sql`
          INSERT INTO capsules
            (id, vault_id, owner_id, title, sender_note, state, unlock_kind,
             unlock_at, unlock_timezone, milestone_member_id, milestone_spec)
          VALUES (uuid_generate_v7(), ${vaultId}, ${actor}, ${body.title ?? null},
                  ${body.note ?? null}, 'draft', ${body.unlockKind},
                  ${body.unlockAt ?? null}, ${body.unlockTimezone ?? null},
                  ${body.milestoneMemberId ?? null},
                  ${body.milestoneSpec ? JSON.stringify(body.milestoneSpec) : null})
          RETURNING id, state
        `);

        const row = created.rows[0];

        // RETURNING came back empty: the INSERT policy refused it. Not an
        // owner or contributor of this vault — or not a member of it at all.
        if (!row) {
          throw new NotFoundException('No such vault, or you may not write to it');
        }

        return { id: row.id, state: row.state };
      }),
    );
  }

  async list(vaultId: string, limit: number, state?: string) {
    const { rows, covers } = await this.db.tx(async (tx) => {
      const result = await tx.execute(sql`
        SELECT c.id, c.title, c.state, c.unlock_kind, c.unlock_at,
               c.unlock_timezone, c.sealed_at, c.editable_until,
               c.delivered_at, c.first_opened_at, c.cancelled_at, c.created_at,
               c.cover_media_id,
               (SELECT count(*) FROM capsule_recipients r WHERE r.capsule_id = c.id)
                 AS recipient_count,
               (SELECT count(*) FROM capsule_memories m WHERE m.capsule_id = c.id)
                 AS memory_count,
               ${this.replyCountSql}
          FROM capsules c
         WHERE c.vault_id = ${vaultId}
           ${state ? sql`AND c.state = ${state}` : sql``}
         ORDER BY COALESCE(c.unlock_at, c.created_at) DESC
         LIMIT ${limit}
      `);
      return {
        rows: result.rows,
        covers: await loadCovers(tx, result.rows.map((r) => String(r.id))),
      };
    });

    return {
      capsules: await Promise.all(
        rows.map(async (r) => ({
          ...this.present(r),
          ...(await signCover(this.storage, covers.get(String(r.id)), this.logger)),
        })),
      ),
    };
  }

  /**
   * One capsule, with who it is for and what it carries.
   *
   * `sender_note` is returned here because the caller is a vault member
   * reading their own vault. The admin console gets a different answer to the
   * same question — it has no SELECT privilege on that column at all.
   */
  async get(capsuleId: string) {
    const result = await this.db.tx(async (tx) => {
      const capsule = await tx.execute(sql`
        SELECT c.id, c.title, c.sender_note, c.state, c.unlock_kind,
               c.unlock_at, c.unlock_timezone, c.milestone_member_id,
               c.milestone_spec, c.sealed_at, c.editable_until,
               c.delivered_at, c.first_opened_at, c.cancelled_at, c.created_at,
               c.vault_id, c.owner_id, c.cover_media_id,
               ${this.replyCountSql}
          FROM capsules c WHERE c.id = ${capsuleId}
      `);

      const c = capsule.rows[0];
      if (!c) return null;

      const covers = await loadCovers(tx, [capsuleId]);

      const recipients = await tx.execute(sql`
        SELECT id, name, email, phone, preferred_channel, member_id,
               delivered_at, opened_at, last_verified_at
          FROM capsule_recipients
         WHERE capsule_id = ${capsuleId}
         ORDER BY created_at
      `);

      const memories = await tx.execute(sql`
        SELECT m.id, m.title, m.occurred_at, m.occurred_precision
          FROM capsule_memories cm
          JOIN memories m ON m.id = cm.memory_id
         WHERE cm.capsule_id = ${capsuleId}
         ORDER BY m.occurred_at
      `);

      return {
        c,
        recipients: recipients.rows,
        memories: memories.rows,
        cover: covers.get(capsuleId),
      };
    });

    if (!result) throw new NotFoundException();

    return {
      ...this.present(result.c),
      ...(await signCover(this.storage, result.cover, this.logger)),
      note: result.c.sender_note,
      milestoneMemberId: result.c.milestone_member_id,
      milestoneSpec: result.c.milestone_spec,

      // No access token here, in any form. It is shown once, when the
      // recipient is added, and after that only its SHA-256 exists.
      recipients: result.recipients.map((r: Record<string, unknown>) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        phone: r.phone,
        preferredChannel: r.preferred_channel,
        memberId: r.member_id,
        deliveredAt: r.delivered_at,
        openedAt: r.opened_at,
        lastVerifiedAt: r.last_verified_at,
      })),

      memories: result.memories.map((m: Record<string, unknown>) => ({
        id: m.id,
        title: m.title,
        occurredAt: m.occurred_at,
        occurredPrecision: m.occurred_precision,
      })),
    };
  }

  /**
   * What recipients wrote back, newest first (BE-25).
   *
   * The capsule's OWNER only. Another vault member can read the capsule but
   * not its replies, and gets the same 404 as a stranger: a reply is written
   * to the sender. `app_owns_capsule()` is the rule, the same function the
   * read policy on `capsule_replies` uses (0028), so it is stated once.
   *
   * Media is signed like every other screen, and no storage key is returned.
   */
  async replies(capsuleId: string, query: ListRepliesDto) {
    const where = [sql`q.capsule_id = ${capsuleId}`];

    if (query.cursor) {
      const [createdAt, id] = decodeCursor(query.cursor, ['s', 's']);
      where.push(sql`(q.created_at, q.id) < (${createdAt}::timestamptz, ${id}::uuid)`);
    }

    const result = await this.db.tx(async (tx) => {
      const owns = await tx.execute<{ owns: boolean }>(
        sql`SELECT app_owns_capsule(${capsuleId}) AS owns`,
      );
      if (!owns.rows[0]?.owns) return null;

      return tx.execute<ReplyRow>(sql`
        SELECT q.id, q.body, q.created_at,
               r.id AS recipient_id, r.name AS recipient_name,
               r.member_id AS recipient_member_id,
               a.id AS media_id, a.kind AS media_kind, a.mime AS media_mime,
               a.storage_key, a.thumb_key
          FROM capsule_replies q
          JOIN capsule_recipients r ON r.id = q.recipient_id
          LEFT JOIN media_assets a
                 ON a.id = q.media_asset_id AND a.deleted_at IS NULL
         WHERE ${sql.join(where, sql` AND `)}
         ORDER BY q.created_at DESC, q.id DESC
         LIMIT ${query.limit + 1}
      `);
    });

    if (!result) throw new NotFoundException();

    const rows = result.rows.slice(0, query.limit);
    const last = rows.at(-1);
    const iso = (v: Date | string) => new Date(v).toISOString();

    const items = await Promise.all(
      rows.map(async (q) => ({
        id: q.id,
        recipient: {
          id: q.recipient_id,
          name: q.recipient_name,
          memberId: q.recipient_member_id,
        },
        body: q.body,
        media:
          q.media_id && q.storage_key
            ? {
                id: q.media_id,
                kind: q.media_kind,
                mime: q.media_mime,
                url: (await this.storage.presignDownload(q.storage_key)).url,
                thumbUrl: q.thumb_key
                  ? (await this.storage.presignDownload(q.thumb_key)).url
                  : null,
              }
            : null,
        createdAt: iso(q.created_at),
      })),
    );

    return {
      items,
      nextCursor:
        result.rows.length > query.limit && last
          ? encodeCursor([iso(last.created_at), last.id])
          : null,
    };
  }

  /**
   * Edit a capsule.
   *
   * The handler checks nothing about sealing. `capsule_freeze()` does, and it
   * raises `23514`, which `translatingPgErrors` turns into a 400 — so the
   * rule is enforced once, in the database, for every writer including a
   * future admin tool or a migration script.
   *
   * The one exception is a new `unlockAt` on a sealed capsule (BE-27): the
   * delivery job must move with it, in this transaction, through
   * `app_reschedule_capsule_delivery()` (0030). No notification or reminder
   * is keyed to the unlock date (BE-15 producers fire on delivery, failure
   * and replies), so nothing else moves.
   */
  async update(capsuleId: string, body: UpdateCapsuleDto) {
    if (Object.keys(body).length === 0) {
      throw new BadRequestException('Nothing to change');
    }

    const actor = ActorContext.userId();

    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        /**
         * A new date on a sealed capsule moves its delivery (BE-27).
         *
         * Read first, under a row lock, so the old date for the audit entry
         * and the decision below see the same row the UPDATE writes.
         */
        const before = await tx.execute<{
          state: string;
          vault_id: string;
          unlock_at: Date | null;
          changes_date: boolean;
          is_future: boolean;
          horizon_days: string | null;
        }>(sql`
          SELECT c.state, c.vault_id, c.unlock_at,
                 (${body.unlockAt ?? null}::timestamptz IS NOT NULL
                  AND ${body.unlockAt ?? null}::timestamptz
                      IS DISTINCT FROM c.unlock_at) AS changes_date,
                 -- The database's clock, as seal() uses.
                 (${body.unlockAt ?? null}::timestamptz > now()) IS TRUE AS is_future,
                 (EXTRACT(epoch FROM ${body.unlockAt ?? null}::timestamptz - now())
                   / 86400)::text AS horizon_days
            FROM capsules c
           WHERE c.id = ${capsuleId}
             FOR UPDATE
        `);

        const c = before.rows[0];
        if (!c) throw new NotFoundException();

        // A cover must be a picture from a memory in THIS capsule (BE-32).
        // Through RLS, so media the caller cannot see is "not in it" too.
        const setsCover = body.coverMediaId !== undefined;
        if (body.coverMediaId) {
          const ok = await tx.execute<{ ok: boolean }>(sql`
            SELECT EXISTS (
              SELECT 1
                FROM media_assets a
                JOIN capsule_memories cm ON cm.memory_id = a.memory_id
                JOIN memories m ON m.id = a.memory_id AND m.deleted_at IS NULL
               WHERE a.id = ${body.coverMediaId}
                 AND cm.capsule_id = ${capsuleId}
                 AND a.deleted_at IS NULL
                 AND a.kind IN ('image', 'video')
            ) AS ok
          `);
          if (!ok.rows[0]?.ok) {
            throw new BadRequestException({
              message: 'Validation failed',
              errors: [
                {
                  field: 'coverMediaId',
                  message: 'must be a photo or video from a memory in this capsule',
                },
              ],
            });
          }
        }

        const reschedule = c.changes_date && c.state !== 'draft';

        if (reschedule) {
          // Too late to move: the worker has it, or it has arrived. Checked
          // before the freeze trigger, whose 400 would say "frozen" about a
          // capsule that is in fact already on its way.
          if (['delivering', 'delivered', 'opened', 'failed'].includes(c.state)) {
            throw new ConflictException(
              `This capsule is ${c.state}; its date can no longer change.`,
            );
          }

          if (c.state === 'sealed') {
            if (!c.is_future) {
              throw new BadRequestException(
                'That unlock time has already passed. Choose a future date.',
              );
            }

            // A later date must still fit the plan, as at seal. The pending
            // count is not asked again: this capsule is already one of them.
            const ent = await tx.execute<{
              max_pending_capsules: number | null;
              max_capsule_horizon_days: number | null;
              pending_now: string;
            }>(sql`SELECT * FROM app_sealing_entitlement(${actor})`);
            const e = ent.rows[0];
            this.assertEntitled(e && { ...e, max_pending_capsules: null }, c.horizon_days);
          }
        }

        /**
         * `editable_until` shrinks with an earlier date, by the same `LEAST`
         * rule seal() uses, so the window never outlives the unlock. It is not
         * one of the columns `capsule_freeze()` guards, and it only moves
         * here for a sealed capsule whose date changes.
         */
        const updated = await tx.execute<{
          id: string;
          state: string;
          unlock_at: Date | null;
          editable_until: Date | null;
          cover_media_id: string | null;
        }>(sql`
          UPDATE capsules SET
            title           = COALESCE(${body.title ?? null}, title),
            sender_note     = COALESCE(${body.note ?? null}, sender_note),
            unlock_at       = COALESCE(${body.unlockAt ?? null}, unlock_at),
            unlock_timezone = COALESCE(${body.unlockTimezone ?? null}, unlock_timezone),
            editable_until  = CASE
              WHEN ${reschedule && c.state === 'sealed'}::boolean
                THEN LEAST(editable_until, ${body.unlockAt ?? null}::timestamptz)
              ELSE editable_until
            END,
            -- Not guarded by capsule_freeze(): may change after sealing.
            cover_media_id  = CASE WHEN ${setsCover}::boolean
                                   THEN ${body.coverMediaId ?? null}::uuid
                                   ELSE cover_media_id END,
            updated_at      = now()
          WHERE id = ${capsuleId}
          RETURNING id, state, unlock_at, editable_until, cover_media_id
        `);

        const row = updated.rows[0];
        if (!row) throw new NotFoundException();

        if (reschedule && row.state === 'sealed') {
          // In this transaction: a date the delivery does not follow is the
          // bug this exists to fix, so both commit or neither does.
          const moved = await tx.execute<{ outcome: string }>(sql`
            SELECT app_reschedule_capsule_delivery(${capsuleId}) AS outcome
          `);
          const outcome = moved.rows[0]?.outcome;

          if (outcome === 'running' || outcome === 'not_sealed') {
            throw new ConflictException(
              'This capsule is being delivered right now; its date can no longer change.',
            );
          }

          await tx.execute(sql`
            INSERT INTO audit_logs
              (id, actor_type, actor_id, vault_id, action, resource_type, resource_id, metadata)
            VALUES (uuid_generate_v7(), 'user', ${actor}, ${c.vault_id},
                    'capsule.rescheduled', 'capsule', ${capsuleId},
                    ${JSON.stringify({
                      from: c.unlock_at ? new Date(c.unlock_at).toISOString() : null,
                      to: row.unlock_at ? new Date(row.unlock_at).toISOString() : null,
                      job: outcome,
                    })}::jsonb)
          `);

          this.logger.log(`Capsule ${capsuleId} rescheduled by ${actor} (${outcome})`);
        }

        const covers = await loadCovers(tx, [capsuleId]);

        return {
          id: row.id,
          state: row.state,
          unlockAt: row.unlock_at,
          editableUntil: row.editable_until,
          coverMediaId: row.cover_media_id,
          ...(await signCover(this.storage, covers.get(capsuleId), this.logger)),
        };
      }),
    );
  }

  /**
   * Add somebody to reach.
   *
   * ═════════════════════════════════════════════════════════════════════════
   *  No credential is handed out here. Not even to the sender.
   * ═════════════════════════════════════════════════════════════════════════
   *
   * The token that opens the capsule is minted by the worker at delivery and
   * travels only in the message that delivers it. A sender who held one could
   * open the capsule the moment it arrived, and "she opened it on her
   * eighteenth birthday" would record the sender's click instead.
   *
   * `access_token_hash` is NOT NULL and unique, so this stores the digest of a
   * random value that is then discarded. It is a placeholder no link was ever
   * built from; the worker overwrites it before the first send.
   */
  async addRecipient(capsuleId: string, body: AddRecipientDto) {
    const placeholder = hashToken(generateSessionToken());

    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        const capsule = await tx.execute<{ vault_id: string; state: string }>(sql`
          SELECT vault_id, state FROM capsules WHERE id = ${capsuleId}
        `);

        const c = capsule.rows[0];
        if (!c) throw new NotFoundException();

        // Adding a recipient to a sealed capsule would change who the promise
        // was made to, after it was made. The freeze trigger does not cover
        // this table, so it is refused here.
        if (c.state !== 'draft') {
          throw new ConflictException(
            `This capsule is ${c.state}; its recipients are settled.`,
          );
        }

        const created = await tx.execute<{ id: string }>(sql`
          INSERT INTO capsule_recipients
            (id, capsule_id, vault_id, member_id, name, email, phone,
             preferred_channel, access_token_hash)
          VALUES (uuid_generate_v7(), ${capsuleId}, ${c.vault_id},
                  ${body.memberId ?? null}, ${body.name}, ${body.email ?? null},
                  ${body.phone ?? null}, ${body.preferredChannel},
                  ${placeholder})
          RETURNING id
        `);

        const row = created.rows[0];
        if (!row) throw new NotFoundException();

        return { id: row.id };
      }),
    );
  }

  async removeRecipient(capsuleId: string, recipientId: string) {
    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        const capsule = await tx.execute<{ state: string }>(
          sql`SELECT state FROM capsules WHERE id = ${capsuleId}`,
        );

        const c = capsule.rows[0];
        if (!c) throw new NotFoundException();

        if (c.state !== 'draft') {
          throw new ConflictException(
            `This capsule is ${c.state}; its recipients are settled.`,
          );
        }

        const gone = await tx.execute<{ id: string }>(sql`
          DELETE FROM capsule_recipients
           WHERE id = ${recipientId} AND capsule_id = ${capsuleId}
          RETURNING id
        `);

        if (!gone.rows[0]) throw new NotFoundException();

        return { removed: true };
      }),
    );
  }

  /** Attach memories. Idempotent — the primary key makes a retry a no-op. */
  async attachMemories(capsuleId: string, body: AttachMemoriesDto) {
    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        const capsule = await tx.execute<{ state: string }>(
          sql`SELECT state FROM capsules WHERE id = ${capsuleId}`,
        );

        const c = capsule.rows[0];
        if (!c) throw new NotFoundException();

        if (c.state !== 'draft') {
          throw new ConflictException(
            `This capsule is ${c.state}; its contents are settled.`,
          );
        }

        const ids = sql.join(
          body.memoryIds.map((id) => sql`(${capsuleId}, ${id})`),
          sql`, `,
        );

        // A memory in another vault is refused by the policy, not by a check
        // here — and `ON CONFLICT DO NOTHING` makes re-sending the same list
        // after a dropped response return the same state rather than an error.
        const added = await tx.execute(sql`
          INSERT INTO capsule_memories (capsule_id, memory_id)
          VALUES ${ids}
          ON CONFLICT DO NOTHING
          RETURNING memory_id
        `);

        const total = await tx.execute<{ n: string }>(sql`
          SELECT count(*) AS n FROM capsule_memories WHERE capsule_id = ${capsuleId}
        `);

        return {
          added: added.rows.length,
          total: Number(total.rows[0].n),
        };
      }),
    );
  }

  /**
   * Seal it. This is the moment the product is about.
   *
   * ═════════════════════════════════════════════════════════════════════════
   *  Sealing and scheduling happen in ONE transaction.
   * ═════════════════════════════════════════════════════════════════════════
   *
   * A capsule sealed without a job is a promise nothing will ever keep: it
   * would sit in the table looking perfect, and simply never arrive. Rather
   * than a second call that might not happen, both writes commit together or
   * neither does.
   */
  async seal(capsuleId: string) {
    const actor = ActorContext.userId();

    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        const found = await tx.execute<{
          id: string;
          state: string;
          unlock_kind: string;
          unlock_at: Date | null;
          owner_id: string;
          recipients: string;
          is_future: boolean | null;
          horizon_days: string | null;
        }>(sql`
          SELECT c.id, c.state, c.unlock_kind, c.unlock_at, c.owner_id,
                 (SELECT count(*) FROM capsule_recipients r
                   WHERE r.capsule_id = c.id) AS recipients,
                 -- Asked of the DATABASE. Whether the unlock is in the future
                 -- must be decided by the clock the scheduler runs on, not by
                 -- this process's idea of now.
                 (c.unlock_at IS NOT NULL AND c.unlock_at > now()) AS is_future,
                 CASE WHEN c.unlock_at IS NOT NULL
                      THEN (EXTRACT(epoch FROM c.unlock_at - now()) / 86400)::text
                 END AS horizon_days
            FROM capsules c
           WHERE c.id = ${capsuleId}
        `);

        const c = found.rows[0];
        if (!c) throw new NotFoundException();

        // Only the owner may seal. The UPDATE policy would refuse it anyway,
        // but silently — and "nothing happened" is a poor answer to "I sealed
        // my capsule".
        if (c.owner_id !== actor) {
          throw new ForbiddenException('Only the capsule’s owner may seal it');
        }

        if (c.state !== 'draft') {
          throw new ConflictException(`This capsule is already ${c.state}.`);
        }

        /**
         * A capsule with nobody to reach cannot be delivered.
         *
         * Refused HERE rather than discovered by the worker. The worker
         * throws on an empty recipient list, which costs five days of
         * day-scale backoff before anybody sees a Sev-0 — for a mistake that
         * was visible the moment the sender pressed seal.
         */
        if (Number(c.recipients) === 0) {
          throw new BadRequestException(
            'A capsule needs at least one recipient before it can be sealed.',
          );
        }

        // The birthday may have changed since the capsule was drafted.
        if (c.unlock_kind === 'milestone') {
          const m = await tx.execute<{ milestone_member_id: string }>(sql`
            SELECT milestone_member_id FROM capsules WHERE id = ${capsuleId}`);
          await this.assertMilestoneBirthday(tx, m.rows[0]!.milestone_member_id);
        }

        if (c.unlock_kind === 'datetime' && !c.is_future) {
          throw new BadRequestException(
            'That unlock time has already passed. Choose a future date.',
          );
        }

        const ent = await tx.execute<{
          max_pending_capsules: number | null;
          max_capsule_horizon_days: number | null;
          pending_now: string;
        }>(sql`SELECT * FROM app_sealing_entitlement(${actor})`);

        this.assertEntitled(ent.rows[0], c.horizon_days);

        /**
         * `editable_until` never outlives the unlock.
         *
         * `LEAST` matters: a capsule unlocking in two minutes with a
         * fifteen-minute grace window would otherwise still be editable while
         * the worker was delivering it — the sender rewriting the message as
         * it was being read.
         */
        const sealed = await tx.execute<{ id: string; editable_until: Date }>(sql`
          UPDATE capsules
             SET state = 'sealed',
                 sealed_at = now(),
                 editable_until = LEAST(
                   now() + make_interval(mins => ${CapsulesService.SEAL_GRACE_MINUTES}),
                   COALESCE(unlock_at, 'infinity'::timestamptz)
                 ),
                 updated_at = now()
           WHERE id = ${capsuleId} AND state = 'draft'
          RETURNING id, editable_until
        `);

        const row = sealed.rows[0];
        if (!row) throw new ConflictException('This capsule is no longer a draft.');

        /**
         * Only a capsule with an instant can be scheduled.
         *
         * `milestone` without a resolved date, and `manual`, are sealed but
         * not enqueued — there is nothing to schedule them for yet. Said
         * plainly in the response rather than left for somebody to discover
         * by waiting.
         */
        const scheduled = c.unlock_at !== null;

        if (scheduled) {
          await tx.execute(sql`
            INSERT INTO scheduled_jobs (id, kind, run_at, payload, state)
            VALUES (uuid_generate_v7(), 'capsule_delivery', ${c.unlock_at},
                    ${JSON.stringify({ capsuleId })}::jsonb, 'pending')
          `);
        }

        this.logger.log(
          `Capsule ${capsuleId} sealed by ${actor}` +
            (scheduled ? `, delivery scheduled` : `, awaiting a date`),
        );

        return {
          id: row.id,
          state: 'sealed',
          editableUntil: row.editable_until,
          scheduled,
          unlockAt: c.unlock_at,
        };
      }),
    );
  }

  /**
   * "Open when Aarav turns 18" needs the day Aarav was born (BE-04). A
   * birthday known only to the month or year, or none, is a 422 — at create
   * and again at seal. A person the caller cannot see gets the same 422.
   */
  private async assertMilestoneBirthday(
    tx: Parameters<Parameters<DbService['tx']>[0]>[0],
    memberId: string,
  ) {
    const found = await tx.execute<{ known: boolean }>(sql`
      SELECT (birthday IS NOT NULL
              AND COALESCE(birthday_precision, 'day') IN ('exact', 'day')) AS known
        FROM members WHERE id = ${memberId}`);
    const row = found.rows[0];
    if (!row || !row.known) {
      throw new UnprocessableEntityException({
        message: 'Validation failed',
        reason: row ? 'milestone_birthday_unknown' : 'milestone_member_not_found',
        errors: [
          {
            field: 'milestoneMemberId',
            message: row
              ? 'this person’s birthday must be known to the day for a milestone capsule'
              : 'is not one of your people',
          },
        ],
      });
    }
  }

  /**
   * The free tier caps CONCURRENT obligations, never lifetime usage.
   *
   * A delivered capsule is never counted again, which is what keeps the
   * growth loop uncapped for free users. `app_sealing_entitlement` does the
   * counting, because the same rule is needed by billing and by the console.
   *
   * No subscription row means no limits are recorded for this user, and the
   * honest response to that is to allow it rather than to invent a number
   * here. Billing is not provisioned yet; when it is, this already enforces.
   */
  private assertEntitled(
    e:
      | {
          max_pending_capsules: number | null;
          max_capsule_horizon_days: number | null;
          pending_now: string;
        }
      | undefined,
    horizonDays: string | null,
  ) {
    if (!e) return;

    if (
      e.max_pending_capsules !== null &&
      Number(e.pending_now) >= e.max_pending_capsules
    ) {
      throw new ConflictException(
        `Your plan allows ${e.max_pending_capsules} capsules waiting to be ` +
          `delivered, and you have ${e.pending_now}. One has to arrive before ` +
          `you can seal another.`,
      );
    }

    if (
      e.max_capsule_horizon_days !== null &&
      horizonDays !== null &&
      Number(horizonDays) > e.max_capsule_horizon_days
    ) {
      throw new ConflictException(
        `Your plan allows scheduling up to ${e.max_capsule_horizon_days} days ` +
          `ahead. Upgrade to promise further into the future.`,
      );
    }
  }

  /**
   * Withdraw the promise.
   *
   * Allowed after sealing, unlike editing, and the distinction is deliberate:
   * a promise you may silently rewrite is not a promise, but a person must
   * always be able to stop something being sent.
   *
   * The job is NOT deleted. The worker checks state and completes without
   * sending — which keeps the record that something was scheduled and then
   * withdrawn, rather than erasing it.
   */
  async cancel(capsuleId: string) {
    const actor = ActorContext.userId();

    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        const cancelled = await tx.execute<{ id: string; state: string }>(sql`
          UPDATE capsules
             SET state = 'cancelled', cancelled_at = now(), updated_at = now()
           WHERE id = ${capsuleId}
             AND owner_id = ${actor}
             AND state IN ('draft', 'sealed')
          RETURNING id, state
        `);

        const row = cancelled.rows[0];

        if (!row) {
          const existing = await tx.execute<{ state: string }>(
            sql`SELECT state FROM capsules WHERE id = ${capsuleId}`,
          );

          const s = existing.rows[0];
          if (!s) throw new NotFoundException();

          throw new ConflictException(
            `This capsule is ${s.state}; it can no longer be withdrawn.`,
          );
        }

        this.logger.log(`Capsule ${capsuleId} cancelled by ${actor}`);

        return { id: row.id, state: row.state };
      }),
    );
  }

  // ── the recipient's side ───────────────────────────────────────────────
  //
  // No account, no session, no actor. A token is the whole credential,
  // because the person opening this may have been eleven when it was written.

  /**
   * Open a capsule with an access token.
   *
   * `app_resolve_recipient` is SECURITY DEFINER and refuses any capsule that
   * is not `delivered` or `opened` — so a token that leaks before the unlock
   * date opens nothing, and there is no window in which an early holder can
   * read ahead.
   */
  async open(rawToken: string) {
    return this.openByHash(hashToken(rawToken));
  }

  /** The same opening, for a caller who already holds the hash (BE-30). */
  async openByHash(tokenHash: string) {
    /**
     * One call, and it must be: every policy in this schema resolves through
     * `app_current_user()`, and here there is nobody to resolve. Reading the
     * capsule through the ordinary actor-scoped connection returns nothing —
     * correctly, which is why this goes through a SECURITY DEFINER function
     * that takes the token as the whole credential.
     *
     * It also records the opening in the same call that returns the content,
     * so a read cannot forget to.
     */
    const result = await this.db.raw.execute<{
      capsule: OpenedCapsuleRow | null;
    }>(sql`SELECT app_open_capsule(${tokenHash}) AS capsule`);

    const capsule = result.rows[0]?.capsule;

    // Not "forbidden", not "expired", not "not yet" — all of which would tell
    // the holder of a bad token something about a capsule they cannot see.
    // One flat answer for every one of those.
    if (!capsule) throw new NotFoundException();

    return this.presentOpened(capsule);
  }

  /**
   * Every storage key in the opened capsule becomes a signed URL, and the key
   * itself is dropped.
   *
   * Built field by field rather than spread from the row, so a key column
   * added to the function later cannot ride along to the client unnoticed:
   * nothing reaches the response unless it is named here.
   */
  private async presentOpened(c: OpenedCapsuleRow) {
    const ttl = CapsulesService.OPEN_URL_TTL_SECONDS;
    const sign = async (key: string | null): Promise<string | null> =>
      key ? (await this.storage.presignDownload(key, ttl)).url : null;

    const memories = await Promise.all(
      c.memories.map(async (m) => ({
        id: m.id,
        title: m.title,
        note: m.note,
        occurredAt: m.occurredAt,
        occurredPrecision: m.occurredPrecision,
        coverMediaId: m.coverMediaId,
        media: await Promise.all(
          m.media.map(async (a) => {
            const [url, thumbUrl, previewUrl, posterUrl] = await Promise.all([
              sign(a.storageKey),
              sign(a.thumbKey),
              sign(a.previewKey),
              sign(a.posterKey),
            ]);
            return {
              id: a.id,
              kind: a.kind,
              mime: a.mime,
              width: a.width,
              height: a.height,
              durationMs: a.durationMs,
              blurhash: a.blurhash,
              url,
              thumbUrl,
              previewUrl,
              posterUrl,
            };
          }),
        ),
      })),
    );

    return {
      id: c.id,
      title: c.title,
      note: c.note,
      from: c.from,
      fromAvatarUrl: await this.openAvatarUrl(c.fromAvatarKey, ttl),
      unlockAt: c.unlockAt,
      deliveredAt: c.deliveredAt,
      firstOpenedAt: c.firstOpenedAt,
      urlExpiresInSeconds: ttl,
      memories,
    };
  }

  /**
   * The sender's picture is decoration; the capsule is not. A failure to sign
   * the avatar costs the avatar, never the opening.
   *
   * Media signing is deliberately NOT forgiving the same way: a capsule that
   * opens with its photographs silently missing looks complete and is not.
   * Better an error the page can retry than a quiet loss nobody knows to ask
   * about.
   */
  private async openAvatarUrl(
    key: string | null,
    ttl: number,
  ): Promise<string | null> {
    if (!key) return null;
    try {
      return (await this.storage.presignDownload(key, ttl)).url;
    } catch (error) {
      this.logger.warn(`sender avatar not signed: ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * Reply to whoever sent it.
   *
   * `app_post_reply` is SECURITY DEFINER and does the whole thing: it
   * resolves the token, refuses any capsule that is not delivered or opened,
   * and writes the reply. The handler does not get to decide any of that.
   */
  async reply(rawToken: string, body: string | undefined, mediaId?: string) {
    return this.replyByHash(hashToken(rawToken), body, mediaId);
  }

  /** The same reply, for a caller who already holds the hash (BE-30). */
  async replyByHash(tokenHash: string, body: string | undefined, mediaId?: string) {
    // The function RAISES 42501 for a bad, revoked or undelivered token rather
    // than returning NULL. Untranslated that was a 500; translated it is the
    // same flat 404 that GET /open/{token} gives for every refusal.
    //
    // 23514 with a mediaId means the attachment was not uploaded with this
    // link, is gone, or is already on another reply (BE-26). Said plainly:
    // the token is valid, so this reveals nothing about anybody else's.
    const result = await translatingPgErrors(async () => {
      try {
        return await this.db.raw.execute<{ app_post_reply: string | null }>(
          sql`SELECT app_post_reply(${tokenHash}, ${body ?? null}, ${mediaId ?? null}) AS app_post_reply`,
        );
      } catch (error) {
        if (mediaId && sqlstate(error) === '23514') {
          throw new BadRequestException('That attachment cannot be used with this reply.');
        }
        throw error;
      }
    });

    const id = result.rows[0]?.app_post_reply;
    if (!id) throw new NotFoundException();

    return { id, posted: true };
  }

  /** The row shape every capsule response shares. */
  private present(r: Record<string, unknown>) {
    return {
      id: r.id,
      title: r.title,
      state: r.state,
      unlockKind: r.unlock_kind,
      unlockAt: r.unlock_at,
      unlockTimezone: r.unlock_timezone,
      sealedAt: r.sealed_at,
      editableUntil: r.editable_until,
      deliveredAt: r.delivered_at,
      firstOpenedAt: r.first_opened_at,
      cancelledAt: r.cancelled_at,
      createdAt: r.created_at,
      // The cover the sender CHOSE, null when the first memory's is used.
      // `coverUrl` / `coverThumbUrl` are what to show either way (BE-32).
      ...(r.cover_media_id !== undefined ? { coverMediaId: r.cover_media_id } : {}),
      ...(r.recipient_count !== undefined
        ? { recipientCount: Number(r.recipient_count) }
        : {}),
      ...(r.memory_count !== undefined
        ? { memoryCount: Number(r.memory_count) }
        : {}),
      // null, not 0, for a vault member who is not the sender: the replies
      // are not theirs to count (BE-25).
      ...(r.reply_count !== undefined
        ? { replyCount: r.reply_count === null ? null : Number(r.reply_count) }
        : {}),
    };
  }
}
