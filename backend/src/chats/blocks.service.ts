import { BadRequestException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { ActorContext } from '../db/actor-context.js';
import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import type { BlockedListDto, ReportUserDto } from './chats.dto.js';
import { chatErrors } from './chats.errors.js';

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

/**
 * Backend-42 (D-22 defaults): block, unblock, the list of people I blocked,
 * and reporting a user. Everything goes through the SECURITY DEFINER
 * functions of 0041; what a block changes elsewhere (messages, requests,
 * groups, search, photos, presence) lives with those features.
 */
@Injectable()
export class BlocksService {
  private readonly log = new Logger(BlocksService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
  ) {}

  /** Idempotent. Unknown or deleted user: 404. Yourself: 400. */
  async block(userId: string): Promise<void> {
    this.notSelf(userId);
    await chatErrors(() => this.db.tx((tx) => tx.execute(sql`SELECT app_user_block(${userId}::uuid)`)));
  }

  /** Idempotent: unblocking someone not blocked is fine too. */
  async unblock(userId: string): Promise<void> {
    await chatErrors(() => this.db.tx((tx) => tx.execute(sql`SELECT app_user_unblock(${userId}::uuid)`)));
  }

  async list(dto: BlockedListDto) {
    let before: [string, string] | null = null;
    if (dto.cursor) before = decodeCursor(dto.cursor, ['s', 's']) as [string, string];

    const result = await this.db.tx((tx) =>
      tx.execute<{
        id: string; name: string; username: string; avatar_key: string | null;
        deleted: boolean; blocked_at: Date | string;
      }>(sql`
        SELECT * FROM app_user_blocked_list(${before?.[0] ?? null}::timestamptz, ${before?.[1] ?? null}::uuid,
                                            ${dto.limit + 1}::integer)
      `),
    );
    const page = result.rows.slice(0, dto.limit);
    const last = page.at(-1);
    return {
      items: await Promise.all(
        page.map(async (r) => ({
          id: r.id,
          name: r.deleted ? 'Deleted user' : r.name,
          username: r.deleted ? null : r.username,
          avatarUrl: r.avatar_key ? await this.sign(r.avatar_key) : null,
          blockedAt: iso(r.blocked_at),
        })),
      ),
      nextCursor: result.rows.length > dto.limit && last ? encodeCursor([iso(last.blocked_at)!, last.id]) : null,
    };
  }

  /** 201 { id, blocked }. The last 5 messages they sent me are attached (in SQL). */
  async report(userId: string, dto: ReportUserDto) {
    this.notSelf(userId);
    const result = await chatErrors(() =>
      this.db.tx((tx) =>
        tx.execute<{ id: string }>(sql`
          SELECT app_user_report(${userId}::uuid, ${dto.reason}::varchar, ${dto.note ?? null}::varchar,
                                 ${dto.block}::boolean) AS id
        `),
      ),
    );
    return { id: result.rows[0]!.id, blocked: dto.block };
  }

  private notSelf(userId: string) {
    if (userId === ActorContext.userId()) {
      throw new BadRequestException({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Validation failed',
        errors: [{ field: 'id', message: 'is you' }],
      });
    }
  }

  private async sign(key: string): Promise<string | null> {
    try {
      return (await this.storage.presignDownload(key)).url;
    } catch (error) {
      this.log.warn(`avatar URL not signed: ${(error as Error).message}`);
      return null;
    }
  }
}
