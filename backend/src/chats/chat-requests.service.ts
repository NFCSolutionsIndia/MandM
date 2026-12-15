import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { ActorContext } from '../db/actor-context.js';
import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import { ChatEvents } from './chat-events.js';
import {
  SEARCH_LIMIT,
  type ListChatRequestsDto,
  type UserSearchDto,
} from './chats.dto.js';
import { chatErrors } from './chats.errors.js';
import { ChatsService } from './chats.service.js';
import { RateLimiter } from './rate-limiter.js';

type RequestRow = {
  id: string;
  kind: 'direct' | 'group';
  box: 'incoming' | 'sent';
  created_at: Date | string;
  user_id: string;
  username: string;
  name: string;
  avatar_key: string | null;
  chat_id: string | null;
  chat_title: string | null;
  chat_avatar_key: string | null;
};

const iso = (v: Date | string) => new Date(v).toISOString();

/**
 * Finding people by username and asking to chat (Backend-39, D-19).
 *
 * Family and connected people chat directly (D-18); anyone else is asked
 * first, like Instagram's message requests, and nothing reaches them until
 * they accept. A recipient who deletes a request is never reported to the
 * sender: it stays "Requested" for them and no second one can be sent.
 *
 * The rules live in the `app_chat_request*` functions (migration 0038); the
 * API cannot read the request tables at all, so it cannot leak them.
 */
@Injectable()
export class ChatRequestsService {
  private readonly log = new Logger(ChatRequestsService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    private readonly events: ChatEvents,
    private readonly chats: ChatsService,
    private readonly limiter: RateLimiter,
  ) {}

  // ─── Search ─────────────────────────────────────────────────────────────

  async search(dto: UserSearchDto) {
    const me = ActorContext.userId() ?? 'anonymous';
    if (!(await this.limiter.hit(`user-search:${me}`, SEARCH_LIMIT.requests, SEARCH_LIMIT.seconds))) {
      throw new HttpException(
        { statusCode: HttpStatus.TOO_MANY_REQUESTS, message: 'Too many searches, try again in a minute' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const after = dto.cursor ? (decodeCursor(dto.cursor, ['s'])[0] as string) : null;

    const result = await this.db.tx((tx) =>
      tx.execute<{ id: string; username: string; name: string; avatar_key: string | null; relation: string }>(sql`
        SELECT * FROM app_user_search(${dto.q}, ${after}, ${dto.limit + 1}::integer)
      `),
    );
    const page = result.rows.slice(0, dto.limit);
    const last = page.at(-1);
    return {
      items: await Promise.all(
        page.map(async (r) => ({
          id: r.id,
          username: r.username,
          name: r.name,
          avatarUrl: r.avatar_key ? await this.sign(r.avatar_key) : null,
          /** family | connected | requested | incoming | none */
          relation: r.relation,
        })),
      ),
      nextCursor: result.rows.length > dto.limit && last ? encodeCursor([last.username]) : null,
    };
  }

  // ─── Requests ───────────────────────────────────────────────────────────

  /**
   * "Message" on a profile. `status` is the HTTP status to answer with:
   * 200 with the chat (allowed, or their request was waiting), 201 with the
   * new request.
   */
  async create(userId: string): Promise<{ status: 200 | 201; body: object }> {
    const me = ActorContext.userId() ?? '';
    const outcome = await chatErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ outcome: 'chat' | 'accepted' | 'requested'; request_id: string | null; chat_id: string | null }>(sql`
          SELECT * FROM app_chat_request(${userId}::uuid)
        `);
        return r.rows[0]!;
      }),
    );

    if (outcome.outcome === 'requested') {
      const request = await this.one(outcome.request_id!);
      this.events.publish({
        type: 'chat_request.created',
        userIds: [userId],
        requestId: outcome.request_id!,
        kind: 'direct',
        fromUserId: me,
        chatId: null,
      });
      return { status: 201, body: { request } };
    }

    if (outcome.outcome === 'accepted') {
      this.announceAccepted(outcome.request_id!, 'direct', userId, outcome.chat_id!);
    }
    return { status: 200, body: { chat: await this.chats.get(outcome.chat_id!) } };
  }

  async list(dto: ListChatRequestsDto) {
    let before: [string, string] | null = null;
    if (dto.cursor) before = decodeCursor(dto.cursor, ['s', 's']) as [string, string];

    const rows = await this.db.tx(async (tx) =>
      (
        await tx.execute<RequestRow>(sql`
          SELECT * FROM app_chat_requests(${dto.box}, ${before?.[0] ?? null}::timestamptz,
                                          ${before?.[1] ?? null}::uuid, ${dto.limit + 1}::integer, NULL::uuid)
        `)
      ).rows,
    );
    const page = rows.slice(0, dto.limit);
    const last = page.at(-1);
    return {
      items: await Promise.all(page.map((r) => this.present(r))),
      nextCursor: rows.length > dto.limit && last ? encodeCursor([iso(last.created_at), last.id]) : null,
    };
  }

  /** The badge on the Chats tab: open requests and group invites waiting for me. */
  async count() {
    const r = await this.db.tx((tx) =>
      tx.execute<{ n: number }>(sql`SELECT app_chat_request_count() AS n`),
    );
    return { incoming: Number(r.rows[0]?.n ?? 0) };
  }

  /** The recipient accepts: the direct chat opens for both, or they join the group. */
  async accept(requestId: string) {
    const accepted = await chatErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ chat_id: string; kind: 'direct' | 'group'; from_user: string }>(sql`
          SELECT * FROM app_chat_request_accept(${requestId}::uuid)
        `);
        return r.rows[0]!;
      }),
    );
    this.announceAccepted(requestId, accepted.kind, accepted.from_user, accepted.chat_id);
    return { chat: await this.chats.get(accepted.chat_id) };
  }

  /**
   * The recipient deletes (hidden, silently, D-19), or the sender cancels.
   * Nobody is told either way.
   */
  async remove(requestId: string): Promise<void> {
    await chatErrors(() =>
      this.db.tx((tx) => tx.execute(sql`SELECT app_chat_request_delete(${requestId}::uuid)`)),
    );
  }

  // ─── Internals ──────────────────────────────────────────────────────────

  private async one(requestId: string) {
    const rows = await this.db.tx(async (tx) =>
      (
        await tx.execute<RequestRow>(sql`
          SELECT * FROM app_chat_requests(NULL, NULL::timestamptz, NULL::uuid, 1, ${requestId}::uuid)
        `)
      ).rows,
    );
    return rows[0] ? this.present(rows[0]) : null;
  }

  private announceAccepted(requestId: string, kind: 'direct' | 'group', senderId: string, chatId: string) {
    const me = ActorContext.userId() ?? '';
    this.events.publish({
      type: 'chat_request.accepted',
      userIds: [senderId],
      requestId,
      kind,
      byUserId: me,
      chatId,
    });
    // The chat appeared (direct) or someone joined (group): refresh the lists.
    void this.chats
      .liveMembers(chatId)
      .then((userIds) => this.events.publish({ type: 'chat.updated', chatId, userIds }))
      .catch((error: Error) => this.log.warn(`chat.updated after accept failed: ${error.message}`));
  }

  private async present(r: RequestRow) {
    return {
      id: r.id,
      /** `direct`: wants to chat. `group`: an invite into `chat`. */
      kind: r.kind,
      box: r.box,
      /** The other person: the sender in incoming, the recipient in sent. */
      user: {
        id: r.user_id,
        username: r.username,
        name: r.name,
        avatarUrl: r.avatar_key ? await this.sign(r.avatar_key) : null,
      },
      chat:
        r.kind === 'group' && r.chat_id
          ? {
              id: r.chat_id,
              title: r.chat_title,
              avatarUrl: r.chat_avatar_key ? await this.sign(r.chat_avatar_key) : null,
            }
          : null,
      createdAt: iso(r.created_at),
    };
  }

  private async sign(key: string): Promise<string | null> {
    try {
      return (await this.storage.presignDownload(key)).url;
    } catch (error) {
      this.log.warn(`could not sign an avatar: ${(error as Error).message}`);
      return null;
    }
  }
}
