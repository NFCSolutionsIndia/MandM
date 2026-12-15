import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { NO_JIT } from '../common/no-jit.js';
import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import type { MediaHubQueryDto } from './archive.dto.js';

type Source = MediaHubQueryDto['source'];
type Kind = 'image' | 'video';

type Row = {
  id: string;
  kind: Kind;
  storage_key: string;
  thumb_key: string | null;
  poster_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  captured_at: Date | string | null;
  created_at: Date | string;
  memory_id: string;
  memory_title: string | null;
  capsule_id: string | null;
  capsule_title: string | null;
  origin: 'vault' | 'received';
  date: string;
  /** The sort instant as Postgres prints it, to the microsecond, for the cursor. */
  sort_at: string;
};

const KINDS: Record<MediaHubQueryDto['type'], readonly Kind[]> = {
  all: ['image', 'video'],
  photo: ['image'],
  video: ['video'],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The caller's live vaults: the start of every vault-side query. */
const MY_VAULTS = sql`(
           SELECT vm.vault_id FROM vault_members vm
            WHERE vm.user_id = app_current_user() AND vm.revoked_at IS NULL)`;

/** A memory of the caller's that went out in a capsule which has been delivered. */
const SENT_MEMORY = sql`
         AND EXISTS (
           SELECT 1 FROM capsule_memories cm
             JOIN capsules c ON c.id = cm.capsule_id
            WHERE cm.memory_id = m.id
              AND c.owner_id = app_current_user()
              AND c.state IN ('delivered', 'opened'))`;

/**
 * The vault side: rows the Media Hub may show from vaults the caller belongs
 * to, with nothing about paging (Backend-34).
 *
 *  - Media of a memory (`purpose = 'memory'`): never an avatar (BE-33) or a
 *    reply attachment (BE-26), which belong to no memory.
 *  - A photo or a video; voice notes are not on this screen.
 *  - Neither the file nor its memory deleted. A file only exists here once
 *    its upload completed: that is when the row is written.
 *  - Only vaults the caller is a live member of. Row-level security already
 *    says so on both tables (`app_vault_role()`), and a member removed from a
 *    vault (`revoked_at`) sees nothing from it; the explicit vault list does
 *    not widen anything, it lets the planner start from the caller's vaults
 *    instead of asking the policy about every row in the table.
 *  - `sent` (Backend-35): only memories the caller sent in a delivered capsule.
 *
 * Exported so a test can EXPLAIN exactly what runs.
 */
export function mediaHubFilter(kinds: readonly string[], sentOnly = false): SQL {
  return sql`
        FROM media_assets a
        JOIN memories m ON m.id = a.memory_id AND m.deleted_at IS NULL
       WHERE a.purpose = 'memory'
         AND a.deleted_at IS NULL
         AND a.kind IN (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
         AND a.vault_id IN ${MY_VAULTS}${sentOnly ? SENT_MEMORY : sql``}`;
}

/** The instant a file belongs to, which orders everything. */
const AT = (alias: string) => sql.raw(`COALESCE(${alias}.captured_at, ${alias}.created_at)`);

/** `{image,video}`: an array literal, because Drizzle would spread a JS array. */
const kindArray = (kinds: readonly string[]) => `{${kinds.join(',')}}`;

function vaultBranch(
  kinds: readonly string[],
  sentOnly: boolean,
  limit: number | null,
  after?: readonly [string, string],
): SQL {
  const keyset = after
    ? sql`AND (${AT('a')}, a.id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
    : sql``;
  const columns = sql`
    SELECT a.id, a.kind, a.storage_key, a.thumb_key, a.poster_key,
           a.width, a.height, a.duration_ms, a.captured_at, a.created_at,
           m.id AS memory_id, m.title AS memory_title,
           NULL::uuid AS capsule_id, NULL::varchar AS capsule_title,
           'vault'::text AS origin`;
  if (limit === null) {
    return sql`${columns} ${mediaHubFilter(kinds, sentOnly)} ${keyset}`;
  }
  // A page: each vault newest-first through ix_media_hub (0039), stopping
  // after `limit`, so the row policies are asked about a page of files per
  // vault rather than every file in it. The caller sorts the vaults' pages
  // together and keeps the first `limit`.
  return sql`
    SELECT x.* FROM ${MY_VAULTS} v
    CROSS JOIN LATERAL (
      ${columns}
        FROM media_assets a
        JOIN memories m ON m.id = a.memory_id AND m.deleted_at IS NULL
       WHERE a.vault_id = v.vault_id
         AND a.purpose = 'memory'
         AND a.deleted_at IS NULL
         AND a.kind IN (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
         ${sentOnly ? SENT_MEMORY : sql``}
         ${keyset}
       ORDER BY ${AT('a')} DESC, a.id DESC
       LIMIT ${limit}
    ) x`;
}

/**
 * The capsule side (Backend-35): what arrived in capsules delivered to the
 * caller, through `app_received_media()` (0035), because those files sit in
 * the sender's vault. Under "All" (`skipMine`) a file the caller can also see
 * through a vault of their own is left to the vault side, so it shows once.
 */
function receivedBranch(
  kinds: readonly string[],
  skipMine: boolean,
  limit: number | null,
  after?: readonly [string, string],
): SQL {
  return sql`
    SELECT f.id, f.kind, f.storage_key, f.thumb_key, f.poster_key,
           f.width, f.height, f.duration_ms, f.captured_at, f.created_at,
           f.memory_id, f.memory_title, f.capsule_id, f.capsule_title,
           'received'::text AS origin
      FROM app_received_media(${kindArray(kinds)}::varchar[],
                              ${after?.[0] ?? null}::timestamptz,
                              ${after?.[1] ?? null}::uuid,
                              ${limit}::integer) f
     ${skipMine ? sql`WHERE f.vault_id NOT IN ${MY_VAULTS}` : sql``}`;
}

/** The rows of one source, each branch already cut to `limit` after the cursor. */
function sourceRows(
  source: Source,
  kinds: readonly string[],
  limit: number | null,
  after?: readonly [string, string],
): SQL {
  switch (source) {
    case 'sent':
      return vaultBranch(kinds, true, limit, after);
    case 'received':
      return receivedBranch(kinds, false, limit, after);
    default:
      // Each side's first `limit` is enough: anything past it on one side has
      // `limit` rows ahead of it already, so cannot make this page.
      return sql`(${vaultBranch(kinds, false, limit, after)})
                 UNION ALL
                 (${receivedBranch(kinds, true, limit, after)})`;
  }
}

/**
 * One page, newest first.
 *
 * The order is the instant a file belongs to, `captured_at`, else
 * `created_at`, newest first, then id. That IS "date descending, then time
 * descending", because the date is that same instant in one timezone; so the
 * keyset needs only (instant, id) and paging cannot skip or repeat a file,
 * however many share a timestamp.
 *
 * For a file from the caller's own vaults, `capsule` is the latest delivered
 * capsule they sent it in, if any; looked up for the page only.
 */
export function mediaHubSql(
  kinds: readonly string[],
  limit: number,
  after?: readonly [string, string],
  source: Source = 'all',
): SQL {
  return sql`
    WITH me AS (
      SELECT u.timezone FROM users u WHERE u.id = app_current_user()
    ),
    page AS (
      SELECT s.* FROM (${sourceRows(source, kinds, limit, after)}) s
       ORDER BY ${AT('s')} DESC, s.id DESC
       LIMIT ${limit}
    )
    SELECT p.id, p.kind, p.storage_key, p.thumb_key, p.poster_key,
           p.width, p.height, p.duration_ms, p.captured_at, p.created_at,
           p.memory_id, p.memory_title, p.origin,
           COALESCE(p.capsule_id, sc.id) AS capsule_id,
           COALESCE(p.capsule_title, sc.title) AS capsule_title,
           to_char((${AT('p')} AT TIME ZONE (SELECT timezone FROM me))::date,
                   'YYYY-MM-DD') AS date,
           to_char(${AT('p')} AT TIME ZONE 'UTC',
                   'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_at
      FROM page p
      LEFT JOIN LATERAL (
        SELECT c.id, c.title
          FROM capsule_memories cm
          JOIN capsules c ON c.id = cm.capsule_id
         WHERE p.origin = 'vault'
           AND cm.memory_id = p.memory_id
           AND c.owner_id = app_current_user()
           AND c.state IN ('delivered', 'opened')
         ORDER BY c.delivered_at DESC NULLS LAST, c.id DESC
         LIMIT 1
      ) sc ON true
     ORDER BY ${AT('p')} DESC, p.id DESC
  `;
}

/**
 * The Media Hub (Backend-34, UserStory-12): every photo and video in the
 * memories the caller can read, own and shared vaults alike (D-17 default),
 * for the app to group by `date`. View only; deleting stays on the memory.
 *
 * Backend-35 adds where a file travelled: `received` (in capsules delivered
 * to the caller) and `sent` (in the caller's capsules that were delivered).
 * `all` is the vault files plus the received ones, each file once.
 */
@Injectable()
export class MediaHubService {
  private readonly log = new Logger(MediaHubService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
  ) {}

  async list(query: MediaHubQueryDto) {
    let after: [string, string] | undefined;
    if (query.cursor) {
      const [at, id] = decodeCursor(query.cursor, ['s', 's']) as [string, string];
      if (!UUID.test(id) || Number.isNaN(Date.parse(at))) {
        throw new BadRequestException({
          message: 'Validation failed',
          errors: [{ field: 'cursor', message: 'is not a cursor this endpoint issued' }],
        });
      }
      after = [at, id];
    }

    const result = await this.db.tx(async (tx) => {
      await tx.execute(NO_JIT);
      return tx.execute<Row>(
        mediaHubSql(KINDS[query.type], query.limit + 1, after, query.source),
      );
    });

    const page = result.rows.slice(0, query.limit);
    const last = page.at(-1);

    return {
      items: await Promise.all(page.map((r) => this.present(r))),
      nextCursor:
        result.rows.length > query.limit && last
          ? encodeCursor([last.sort_at, last.id])
          : null,
    };
  }

  /** `{ total, photos, videos }`, by the same rules as the list. */
  async summary(source: Source = 'all') {
    // The vault side is counted by app_media_hub_count() (0039), which checks
    // the caller's vaults once instead of asking the row policies about every
    // file; the received side is small and uses the list's own rows.
    const vaultSide =
      source === 'received'
        ? sql`SELECT 0::bigint AS photos, 0::bigint AS videos`
        : sql`SELECT photos, videos FROM app_media_hub_count(${source === 'sent'})`;
    const receivedSide =
      source === 'sent'
        ? sql`SELECT 0::bigint AS photos, 0::bigint AS videos`
        : sql`SELECT count(*) FILTER (WHERE s.kind = 'image') AS photos,
                     count(*) FILTER (WHERE s.kind = 'video') AS videos
                FROM (${receivedBranch(KINDS.all, source === 'all', null)}) s`;

    const result = await this.db.tx(async (tx) => {
      await tx.execute(NO_JIT);
      return tx.execute<{ photos: string; videos: string }>(sql`
        SELECT sum(t.photos) AS photos, sum(t.videos) AS videos
          FROM (${vaultSide} UNION ALL ${receivedSide}) t
      `);
    });
    const photos = Number(result.rows[0]?.photos ?? 0);
    const videos = Number(result.rows[0]?.videos ?? 0);
    return { total: photos + videos, photos, videos };
  }

  private async present(r: Row) {
    // The picture for the grid: the thumbnail once one is made, else a
    // video's poster frame or the photo itself. A video with neither has no
    // picture yet, and the app shows its placeholder.
    const picture = r.thumb_key ?? (r.kind === 'video' ? r.poster_key : r.storage_key);
    const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

    const [url, thumbnailUrl] = await Promise.all([
      this.sign(r.storage_key),
      picture ? this.sign(picture) : null,
    ]);

    return {
      id: r.id,
      type: r.kind === 'video' ? ('video' as const) : ('photo' as const),
      date: r.date,
      capturedAt: iso(r.captured_at),
      createdAt: iso(r.created_at),
      thumbnailUrl,
      url,
      width: r.width,
      height: r.height,
      durationSeconds:
        r.kind === 'video' && r.duration_ms !== null
          ? Math.round(Number(r.duration_ms) / 100) / 10
          : null,
      memory: { id: r.memory_id, title: r.memory_title },
      // Backend-35. `received`: it arrived in a capsule, open it with
      // GET /me/received-capsules/{capsule.id}, not the memory (which is in
      // the sender's vault). `vault`: one of the caller's own vaults;
      // `capsule` is the latest delivered capsule they sent it in, or null.
      origin: r.origin,
      capsule: r.capsule_id ? { id: r.capsule_id, title: r.capsule_title } : null,
    };
  }

  /** A grid with a missing tile beats no grid. */
  private async sign(key: string): Promise<string | null> {
    try {
      return (await this.storage.presignDownload(key)).url;
    } catch (error) {
      this.log.warn(`media URL not signed: ${(error as Error).message}`);
      return null;
    }
  }
}
