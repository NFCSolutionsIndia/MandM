import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { NO_JIT } from '../common/no-jit.js';
import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import type { MediaHubQueryDto } from './archive.dto.js';

type Row = {
  id: string;
  kind: 'image' | 'video';
  storage_key: string;
  thumb_key: string | null;
  poster_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  captured_at: Date | string | null;
  created_at: Date | string;
  date: string;
  /** The sort instant as Postgres prints it, to the microsecond, for the cursor. */
  sort_at: string;
  memory_id: string;
  memory_title: string | null;
};

const KINDS: Record<MediaHubQueryDto['type'], readonly ('image' | 'video')[]> = {
  all: ['image', 'video'],
  photo: ['image'],
  video: ['video'],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The rows the Media Hub may show, with nothing about paging (Backend-34).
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
 *
 * Exported so a test can EXPLAIN exactly what runs.
 */
export function mediaHubFilter(kinds: readonly string[]): SQL {
  return sql`
        FROM media_assets a
        JOIN memories m ON m.id = a.memory_id AND m.deleted_at IS NULL
       WHERE a.purpose = 'memory'
         AND a.deleted_at IS NULL
         AND a.kind IN (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
         AND a.vault_id IN (
           SELECT vm.vault_id FROM vault_members vm
            WHERE vm.user_id = app_current_user() AND vm.revoked_at IS NULL)`;
}

/**
 * One page, newest first.
 *
 * The order is the instant a file belongs to, `captured_at`, else
 * `created_at`, newest first, then id. That IS "date descending, then time
 * descending", because the date is that same instant in one timezone; so the
 * keyset needs only (instant, id) and paging cannot skip or repeat a file,
 * however many share a timestamp.
 */
export function mediaHubSql(
  kinds: readonly string[],
  limit: number,
  after?: readonly [string, string],
): SQL {
  const keyset = after
    ? sql`AND (COALESCE(a.captured_at, a.created_at), a.id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
    : sql``;

  return sql`
    WITH me AS (
      SELECT u.timezone FROM users u WHERE u.id = app_current_user()
    )
    SELECT a.id, a.kind, a.storage_key, a.thumb_key, a.poster_key,
           a.width, a.height, a.duration_ms, a.captured_at, a.created_at,
           to_char((COALESCE(a.captured_at, a.created_at) AT TIME ZONE
                      (SELECT timezone FROM me))::date, 'YYYY-MM-DD') AS date,
           to_char(COALESCE(a.captured_at, a.created_at) AT TIME ZONE 'UTC',
                   'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_at,
           m.id AS memory_id, m.title AS memory_title
      ${mediaHubFilter(kinds)}
       ${keyset}
     ORDER BY COALESCE(a.captured_at, a.created_at) DESC, a.id DESC
     LIMIT ${limit}
  `;
}

/**
 * The Media Hub (Backend-34, UserStory-12): every photo and video in the
 * memories the caller can read, own and shared vaults alike (D-17 default),
 * for the app to group by `date`. View only; deleting stays on the memory.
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
      return tx.execute<Row>(mediaHubSql(KINDS[query.type], query.limit + 1, after));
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
  async summary() {
    const result = await this.db.tx(async (tx) => {
      await tx.execute(NO_JIT);
      return tx.execute<{ photos: string; videos: string }>(sql`
        SELECT count(*) FILTER (WHERE a.kind = 'image') AS photos,
               count(*) FILTER (WHERE a.kind = 'video') AS videos
        ${mediaHubFilter(KINDS.all)}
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
