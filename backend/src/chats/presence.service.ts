import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DbService } from '../db/db.service.js';
import { ChatEvents } from './chat-events.js';
import { ChatRedis } from './chat-redis.js';

/** How long an instance's claim that a user is online lasts without a refresh. */
export const PRESENCE_TTL_SECONDS = 60;
/** How often an instance refreshes the claims for the users it has sockets for. */
export const PRESENCE_REFRESH_MS = 20_000;

const key = (userId: string) => `mm:presence:${userId}`;

/**
 * Who is online right now (Backend-37).
 *
 * Online means "has at least one open socket on some API instance". Each
 * instance counts its own sockets per user and, with Redis, writes a claim
 * `mm:presence:<user>` → { <instanceId>: <expires at ms> } that it refreshes
 * every {@link PRESENCE_REFRESH_MS}. The whole key also expires after
 * {@link PRESENCE_TTL_SECONDS}, so an instance that dies without saying
 * goodbye stops counting within a minute — nothing has to clean up after it.
 *
 * Without Redis the local count is the whole truth.
 *
 * Going offline stamps `users.last_seen_at`, which is what "last seen" shows.
 * Both changes are announced only to people who share a chat with the user:
 * nobody else learns when someone opens the app.
 */
@Injectable()
export class PresenceService implements OnModuleDestroy {
  private readonly log = new Logger(PresenceService.name);
  private readonly local = new Map<string, number>();
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly db: DbService,
    private readonly redis: ChatRedis,
    private readonly events: ChatEvents,
  ) {
    this.timer = setInterval(() => void this.refresh(), PRESENCE_REFRESH_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** A socket for `userId` opened on this instance. */
  async connected(userId: string): Promise<void> {
    const count = (this.local.get(userId) ?? 0) + 1;
    this.local.set(userId, count);
    if (count > 1) return;

    const wasOnline = await this.onlineElsewhere(userId);
    await this.claim(userId);
    if (!wasOnline) await this.announce(userId, true);
  }

  /** A socket for `userId` on this instance closed. */
  async disconnected(userId: string): Promise<void> {
    const count = (this.local.get(userId) ?? 0) - 1;
    if (count > 0) {
      this.local.set(userId, count);
      return;
    }
    this.local.delete(userId);
    await this.release(userId);
    if (!(await this.onlineElsewhere(userId))) await this.announce(userId, false);
  }

  /** Which of `userIds` are online now, on any instance. */
  async online(userIds: string[]): Promise<Set<string>> {
    const result = new Set(userIds.filter((id) => this.local.has(id)));
    const pub = this.redis.pub;
    const rest = userIds.filter((id) => !result.has(id));
    if (!pub || rest.length === 0) return result;
    try {
      const now = Date.now();
      const pipeline = pub.pipeline();
      for (const id of rest) pipeline.hvals(key(id));
      const replies = (await pipeline.exec()) ?? [];
      replies.forEach(([error, values], i) => {
        if (!error && (values as string[]).some((v) => Number(v) > now)) result.add(rest[i]!);
      });
    } catch (error) {
      this.log.warn(`presence lookup failed: ${(error as Error).message}`);
    }
    return result;
  }

  // ─── Redis claims ───────────────────────────────────────────────────────

  private async onlineElsewhere(userId: string): Promise<boolean> {
    const pub = this.redis.pub;
    if (!pub) return false;
    try {
      const claims = await pub.hgetall(key(userId));
      const now = Date.now();
      return Object.entries(claims).some(
        ([instance, until]) => instance !== this.redis.instanceId && Number(until) > now,
      );
    } catch (error) {
      this.log.warn(`presence read failed: ${(error as Error).message}`);
      return false;
    }
  }

  private async claim(userId: string): Promise<void> {
    const pub = this.redis.pub;
    if (!pub) return;
    try {
      await pub
        .multi()
        .hset(key(userId), this.redis.instanceId, String(Date.now() + PRESENCE_TTL_SECONDS * 1000))
        .expire(key(userId), PRESENCE_TTL_SECONDS)
        .exec();
    } catch (error) {
      this.log.warn(`presence write failed: ${(error as Error).message}`);
    }
  }

  private async release(userId: string): Promise<void> {
    try {
      await this.redis.pub?.hdel(key(userId), this.redis.instanceId);
    } catch (error) {
      this.log.warn(`presence release failed: ${(error as Error).message}`);
    }
  }

  private async refresh(): Promise<void> {
    if (!this.redis.pub) return;
    for (const userId of this.local.keys()) await this.claim(userId);
  }

  // ─── Telling the people who can see it ──────────────────────────────────

  private async announce(userId: string, online: boolean): Promise<void> {
    try {
      const { lastSeenAt, userIds } = await this.db.txAs(userId, async (tx) => {
        const seen = await tx.execute<{ at: Date | string | null }>(
          sql`SELECT app_chat_touch_seen() AS at`,
        );
        // Everyone I am in a chat with now (the policy already limits the
        // rows to chats I am in).
        const others = await tx.execute<{ user_id: string }>(sql`
          SELECT DISTINCT other.user_id
            FROM conversation_members mine
            JOIN conversation_members other ON other.conversation_id = mine.conversation_id
           WHERE mine.user_id = ${userId} AND mine.left_at IS NULL
             AND other.left_at IS NULL AND other.user_id <> ${userId}
             -- Backend-42: no presence either way between blocked people.
             AND NOT app_chat_blocked(other.user_id)
        `);
        const at = seen.rows[0]?.at ?? null;
        return {
          lastSeenAt: at === null ? null : new Date(at).toISOString(),
          userIds: others.rows.map((r) => r.user_id),
        };
      });
      if (userIds.length === 0) return;
      this.events.publish({
        type: 'presence',
        userIds,
        userId,
        online,
        lastSeenAt: online ? null : lastSeenAt,
      });
    } catch (error) {
      this.log.warn(`presence announce failed: ${(error as Error).message}`);
    }
  }
}
