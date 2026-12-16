import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { translatingPgErrors } from '../common/pg-errors.js';
import { ActorContext } from '../db/actor-context.js';
import { DbService, type Tx } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import {
  STATUS_POST_LIMIT,
  STATUS_TTL_HOURS,
  type PostStatusDto,
  type StatusPrivacyDto,
} from './statuses.dto.js';

const uuidArray = (ids: readonly string[]) => `{${ids.join(',')}}`;
const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

type StatusRow = {
  id: string;
  user_id: string;
  client_id: string;
  kind: 'photo' | 'video' | 'text';
  text: string | null;
  background: string | null;
  font: string | null;
  caption: string | null;
  created_at: Date | string;
  expires_at: Date | string;
  storage_key: string | null;
  thumb_key: string | null;
  poster_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
};

export interface StatusItem {
  id: string;
  kind: 'photo' | 'video' | 'text';
  url: string | null;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  text: string | null;
  background: string | null;
  font: string | null;
  caption: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface StatusAuthor {
  id: string;
  name: string;
  avatarUrl: string | null;
}

/** The columns every Status read selects, with its file (if any). */
const STATUS_COLUMNS = sql`
  s.id, s.user_id, s.client_id, s.kind, s.text, s.background, s.font, s.caption,
  s.created_at, s.expires_at,
  m.storage_key, m.thumb_key, m.poster_key, m.width, m.height, m.duration_ms`;

/**
 * Status (Backend-45, decision D-20 defaults).
 *
 * Who may see an update is fixed when it is posted: `app_status_set_audience`
 * writes one `status_audience` row per viewer from the author's privacy
 * setting at that moment. RLS on `statuses` (and on the file, through
 * `media_read`) then shows an update only to its author, or to a viewer in
 * its audience while it is live and neither has blocked the other. Every
 * read here also filters `expires_at > now()`, so an update is gone the
 * moment it expires even before the cleanup job runs.
 *
 * Views (`viewed`, `viewCount`) are recorded by Backend-46; until then they
 * read false / 0.
 */
@Injectable()
export class StatusesService {
  private readonly log = new Logger(StatusesService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
  ) {}

  /** `POST /statuses`: 201 with the update; the same clientId again returns it unchanged. */
  async post(body: PostStatusDto) {
    const me = this.me();
    const row = await translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        const existing = await this.byClientId(tx, me, body.clientId);
        if (existing) return existing;

        const recent = await tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM statuses
           WHERE user_id = ${me} AND created_at > now() - interval '24 hours'`);
        if ((recent.rows[0]?.n ?? 0) >= STATUS_POST_LIMIT) {
          throw new HttpException(
            {
              statusCode: HttpStatus.TOO_MANY_REQUESTS,
              code: 'status_limit',
              message: `At most ${STATUS_POST_LIMIT} updates in 24 hours`,
            },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }

        let mediaId: string | null = null;
        if (body.kind !== 'text') {
          mediaId = body.mediaId ?? null;
          await this.checkMedia(tx, me, mediaId!, body.kind);
        }
        const text = body.kind === 'text' ? body.text!.trim() : null;
        const caption = body.kind === 'text' ? null : body.caption?.trim() || null;
        const background = body.kind === 'text' ? (body.background ?? 'teal') : null;
        const font = body.kind === 'text' ? (body.font ?? 'sans') : null;

        const inserted = await tx.execute<{ id: string }>(sql`
          INSERT INTO statuses (id, user_id, client_id, kind, media_id, text, background, font, caption, expires_at)
          VALUES (uuid_generate_v7(), ${me}, ${body.clientId}, ${body.kind}, ${mediaId}, ${text}, ${background}, ${font}, ${caption},
                  now() + make_interval(hours => ${STATUS_TTL_HOURS}))
          ON CONFLICT (user_id, client_id) DO NOTHING
          RETURNING id`);
        const id = inserted.rows[0]?.id;
        if (!id) {
          // A concurrent retry with the same clientId won the race.
          const raced = await this.byClientId(tx, me, body.clientId);
          if (raced) return raced;
          throw new NotFoundException();
        }
        await tx.execute(sql`SELECT app_status_set_audience(${id}::uuid)`);
        const created = await this.select(tx, sql`s.id = ${id}`);
        return created[0]!;
      }),
    );
    return { ...(await this.present(row)), viewCount: 0 };
  }

  /** `GET /statuses/feed`: my live updates, then my contacts' (unviewed first, newest first), then the muted. */
  async feed() {
    const me = this.me();
    const { mine, others, muted, people } = await this.db.tx(async (tx) => {
      const mine = await this.select(tx, sql`s.user_id = ${me}`);
      const others = await this.select(
        tx,
        sql`s.user_id <> ${me} AND EXISTS (
              SELECT 1 FROM status_audience a WHERE a.status_id = s.id AND a.user_id = ${me})`,
      );
      const mutes = await tx.execute<{ muted_user_id: string }>(
        sql`SELECT muted_user_id FROM status_mutes WHERE user_id = ${me}`,
      );
      const authorIds = [...new Set(others.map((r) => r.user_id))];
      const people = await this.people(tx, authorIds);
      return { mine, others, muted: new Set(mutes.rows.map((m) => m.muted_user_id)), people };
    });

    const groups = new Map<string, StatusRow[]>();
    for (const r of others) {
      const list = groups.get(r.user_id) ?? [];
      list.push(r);
      groups.set(r.user_id, list);
    }
    const authors = await Promise.all(
      [...groups].map(async ([userId, rows]) => {
        const user = people.get(userId);
        if (!user) return null;
        const items = await Promise.all(rows.map(async (r) => ({ ...(await this.present(r)), viewed: false })));
        return {
          user,
          items,
          allViewed: items.every((i) => i.viewed),
          latestAt: items[items.length - 1]!.createdAt,
        };
      }),
    );
    const order = (a: { allViewed: boolean; latestAt: string }, b: { allViewed: boolean; latestAt: string }) =>
      Number(a.allViewed) - Number(b.allViewed) || b.latestAt.localeCompare(a.latestAt);
    const live = authors.filter((a): a is NonNullable<typeof a> => a !== null);

    return {
      mine: { items: await Promise.all(mine.map(async (r) => ({ ...(await this.present(r)), viewCount: 0 }))) },
      recent: live.filter((a) => !muted.has(a.user.id)).sort(order),
      muted: live.filter((a) => muted.has(a.user.id)).sort(order),
    };
  }

  /** `GET /statuses/users/{userId}`: 404 when they have nothing live that I may see. */
  async ofUser(userId: string) {
    const me = this.me();
    const { rows, people } = await this.db.tx(async (tx) => {
      const rows = await this.select(
        tx,
        userId === me
          ? sql`s.user_id = ${me}`
          : sql`s.user_id = ${userId} AND EXISTS (
                  SELECT 1 FROM status_audience a WHERE a.status_id = s.id AND a.user_id = ${me})`,
      );
      return { rows, people: rows.length ? await this.people(tx, [userId]) : new Map<string, StatusAuthor>() };
    });
    const user = people.get(userId);
    if (rows.length === 0 || !user) throw new NotFoundException();
    const items = await Promise.all(
      rows.map(async (r) => ({
        ...(await this.present(r)),
        ...(userId === me ? { viewCount: 0 } : { viewed: false }),
      })),
    );
    return { user, items, allViewed: userId === me ? true : false, latestAt: items[items.length - 1]!.createdAt };
  }

  /** `DELETE /statuses/{id}`: the author only (anyone else gets 404); the file is removed too. */
  async remove(id: string) {
    const keys = await translatingPgErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ storage_key: string | null }>(
          sql`SELECT * FROM app_status_delete(${id}::uuid)`,
        );
        return r.rows;
      }),
    );
    await this.removeFiles(keys.map((k) => k.storage_key).filter((k): k is string => Boolean(k)));
  }

  /** `GET /statuses/privacy`: `contacts` unless I have chosen otherwise. */
  async privacy() {
    const me = this.me();
    return this.db.tx(async (tx) => {
      const p = await tx.execute<{ mode: string }>(sql`SELECT mode FROM status_privacy WHERE user_id = ${me}`);
      const list = await tx.execute<{ member_id: string }>(
        sql`SELECT member_id FROM status_privacy_list WHERE user_id = ${me} ORDER BY member_id`,
      );
      const mode = p.rows[0]?.mode ?? 'contacts';
      return { mode, userIds: mode === 'contacts' ? [] : list.rows.map((r) => r.member_id) };
    });
  }

  /** `PUT /statuses/privacy`: every `userIds` entry must be one of my contacts (else 422). */
  async setPrivacy(body: StatusPrivacyDto) {
    const me = this.me();
    const ids = body.mode === 'contacts' ? [] : [...new Set(body.userIds)];
    await this.db.tx(async (tx) => {
      if (ids.length) {
        const contacts = await this.contacts(tx);
        const strangers = ids.filter((id) => !contacts.has(id));
        if (strangers.length) {
          throw new UnprocessableEntityException({
            message: 'Validation failed',
            errors: [{ field: 'userIds', message: `not your contacts: ${strangers.join(', ')}` }],
          });
        }
      }
      await tx.execute(sql`
        INSERT INTO status_privacy (user_id, mode, updated_at) VALUES (${me}, ${body.mode}, now())
        ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode, updated_at = now()`);
      await tx.execute(sql`DELETE FROM status_privacy_list WHERE user_id = ${me}`);
      if (ids.length) {
        await tx.execute(sql`
          INSERT INTO status_privacy_list (user_id, member_id)
          SELECT ${me}, unnest(${uuidArray(ids)}::uuid[])`);
      }
    });
    return { mode: body.mode, userIds: [...ids].sort() };
  }

  /** `PUT|DELETE /statuses/mutes/{userId}`: muting needs a contact (else 404); unmuting always succeeds. */
  async mute(userId: string, on: boolean) {
    const me = this.me();
    if (on && userId === me) {
      throw new BadRequestException({
        message: 'Validation failed',
        errors: [{ field: 'userId', message: 'you cannot mute yourself' }],
      });
    }
    await this.db.tx(async (tx) => {
      if (!on) {
        await tx.execute(sql`DELETE FROM status_mutes WHERE user_id = ${me} AND muted_user_id = ${userId}`);
        return;
      }
      if (!(await this.contacts(tx)).has(userId)) throw new NotFoundException();
      await tx.execute(sql`
        INSERT INTO status_mutes (user_id, muted_user_id) VALUES (${me}, ${userId})
        ON CONFLICT DO NOTHING`);
    });
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  private me(): string {
    const me = ActorContext.userId();
    if (!me) throw new NotFoundException();
    return me;
  }

  /** Live updates matching `where`, oldest first (the order they are watched in). */
  private async select(tx: Tx, where: ReturnType<typeof sql>): Promise<StatusRow[]> {
    const r = await tx.execute<StatusRow>(sql`
      SELECT ${STATUS_COLUMNS}
        FROM statuses s
        LEFT JOIN media_assets m ON m.id = s.media_id AND m.deleted_at IS NULL
       WHERE s.deleted_at IS NULL AND s.expires_at > now() AND ${where}
       ORDER BY s.created_at, s.id`);
    return r.rows;
  }

  private async byClientId(tx: Tx, me: string, clientId: string): Promise<StatusRow | null> {
    const r = await tx.execute<StatusRow>(sql`
      SELECT ${STATUS_COLUMNS}
        FROM statuses s
        LEFT JOIN media_assets m ON m.id = s.media_id
       WHERE s.user_id = ${me} AND s.client_id = ${clientId}`);
    return r.rows[0] ?? null;
  }

  /** The file must be my own unused `status` upload of the matching kind; anything else is 422. */
  private async checkMedia(tx: Tx, me: string, mediaId: string, kind: 'photo' | 'video') {
    const r = await tx.execute<{ kind: string; purpose: string; owner_id: string; used: boolean }>(sql`
      SELECT m.kind, m.purpose, m.owner_id,
             EXISTS (SELECT 1 FROM statuses s WHERE s.media_id = m.id) AS used
        FROM media_assets m
       WHERE m.id = ${mediaId} AND m.deleted_at IS NULL`);
    const m = r.rows[0];
    const fail = (message: string) =>
      new UnprocessableEntityException({ message: 'Validation failed', errors: [{ field: 'mediaId', message }] });
    if (!m || m.owner_id !== me || m.purpose !== 'status') throw fail('not one of your Status uploads');
    if (m.used) throw fail('this file is already posted');
    if ((kind === 'photo' ? 'image' : 'video') !== m.kind) throw fail(`is not a ${kind}`);
  }

  private async contacts(tx: Tx): Promise<Set<string>> {
    const r = await tx.execute<{ user_id: string }>(sql`SELECT user_id FROM app_status_contacts()`);
    return new Set(r.rows.map((c) => c.user_id));
  }

  private async people(tx: Tx, ids: string[]): Promise<Map<string, StatusAuthor>> {
    const map = new Map<string, StatusAuthor>();
    if (ids.length === 0) return map;
    const r = await tx.execute<{ id: string; name: string; avatar_key: string | null; deleted: boolean }>(
      sql`SELECT id, name, avatar_key, deleted FROM app_chat_people(${uuidArray(ids)}::uuid[])`,
    );
    await Promise.all(
      r.rows
        .filter((p) => !p.deleted)
        .map(async (p) => {
          map.set(p.id, { id: p.id, name: p.name, avatarUrl: p.avatar_key ? await this.sign(p.avatar_key) : null });
        }),
    );
    return map;
  }

  private async present(r: StatusRow): Promise<StatusItem> {
    const url = r.storage_key ? await this.sign(r.storage_key) : null;
    const thumbKey = r.thumb_key ?? r.poster_key;
    return {
      id: r.id,
      kind: r.kind,
      url,
      thumbnailUrl: thumbKey ? await this.sign(thumbKey) : r.kind === 'photo' ? url : null,
      width: r.width,
      height: r.height,
      durationSeconds: r.duration_ms !== null ? Math.round(Number(r.duration_ms) / 100) / 10 : null,
      text: r.text,
      background: r.background,
      font: r.font,
      caption: r.caption,
      createdAt: iso(r.created_at)!,
      expiresAt: iso(r.expires_at)!,
    };
  }

  /** Best effort: the row is already gone, so a failed removal only leaves an unreachable object. */
  private async removeFiles(keys: string[]) {
    if (!this.storage.configured) return;
    for (const key of keys) {
      await this.storage.remove(key).catch((error: unknown) => {
        this.log.warn(`status file not removed: ${(error as Error).message}`);
      });
    }
  }

  private async sign(key: string): Promise<string | null> {
    try {
      return (await this.storage.presignDownload(key)).url;
    } catch (error) {
      this.log.warn(`status URL not signed: ${(error as Error).message}`);
      return null;
    }
  }
}
