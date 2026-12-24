import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { ActorContext } from '../db/actor-context.js';
import { CHAT_UPLOAD } from '../archive/archive.dto.js';
import { DbService, type Tx } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import { ChatEvents } from './chat-events.js';
import { PresenceService } from './presence.service.js';
import { DELETED_TEXT, previewText, systemText, type MessageMeta, type NameOf } from './chat-text.js';
import {
  DELETE_FOR_EVERYONE_WINDOW,
  EDIT_WINDOW,
  SEND_LIMIT,
  type AddMembersDto,
  type ContactsDto,
  type DeleteManyDto,
  type EditMessageDto,
  type StarredDto,
  type CreateGroupDto,
  type ListChatsDto,
  type ListMessagesDto,
  type MuteDto,
  type OpenDirectDto,
  type SendMessageDto,
  type SetRoleDto,
  type UpdateGroupDto,
} from './chats.dto.js';
import { chatBlocked, chatErrors } from './chats.errors.js';

type Person = {
  id: string;
  name: string | null;
  username: string | null;
  avatarUrl: string | null;
  lastSeenAt: string | null;
  deleted: boolean;
  /** Backend-42: they blocked the caller, so no photo, last seen or online. */
  hidden: boolean;
};

/** Backend-42: who of a set has a block with the caller, and which way. */
type Blocks = Map<string, { byMe: boolean; byThem: boolean }>;

type ChatRow = {
  id: string;
  kind: 'direct' | 'group';
  title: string | null;
  sort_at: Date | string;
  my_role: 'admin' | 'member';
  left_at: Date | string | null;
  muted_until: Date | string | null;
  other_user_id: string | null;
  other_name: string | null;
  other_deleted: boolean | null;
  avatar_key: string | null;
  last_id: string | null;
  last_kind: string | null;
  last_body: string | null;
  last_deleted: boolean | null;
  last_sender_id: string | null;
  last_sender_name: string | null;
  last_meta: MessageMeta | null;
  last_at: Date | string | null;
  unread_count: number;
};

/** A message's ticks, for my own messages. */
type Ticks = 'sent' | 'delivered' | 'read';

type MessageRow = {
  id: string;
  conversation_id: string;
  client_id: string | null;
  kind: string;
  body: string | null;
  sender_id: string | null;
  meta: MessageMeta | null;
  created_at: Date | string;
  edited_at: Date | string | null;
  deleted_for_everyone: boolean;
  reply_to_id: string | null;
  media_id: string | null;
  media_kind: string | null;
  storage_key: string | null;
  thumb_key: string | null;
  poster_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  mime: string | null;
  bytes: string | null;
  file_name: string | null;
  status: Ticks | null;
};

/** Backend-44: what a reply quotes, from `app_chat_reply_quotes()`. */
type QuoteRow = {
  message_id: string; id: string; chat_id: string | null; sender_id: string | null; sender_name: string | null;
  sender_deleted: boolean | null; kind: string; body: string | null; deleted: boolean; meta: MessageMeta | null;
  media_kind: string | null; storage_key: string | null; thumb_key: string | null; file_name: string | null;
};

/** Backend-43: a MandM user shared as a contact, as the reader sees them. */
type ContactCardRow = {
  message_id: string; user_id: string; name: string | null; username: string | null;
  avatar_key: string | null; deleted: boolean; relation: string;
};

/** Backend-43: a shared memory's card, or unavailable. */
type MemoryCardRow = {
  message_id: string; memory_id: string; available: boolean; title: string | null;
  occurred_at: Date | string | null; media_count: number | null;
  cover_kind: string | null; cover_key: string | null; cover_thumb_key: string | null;
};

/** Backend-54: a message's reactions, grouped by emoji, most used first. */
type Reaction = { emoji: string; count: number; mine: boolean };

/** What each message kind may carry as its attachment (Backend-38). */
const MEDIA_FOR: Record<string, string> = {
  photo: 'image', video: 'video', voice: 'audio',
  // Backend-43
  document: 'document', audio: 'audio',
};

/** A mute "always" is stored as a date nobody will reach. */
const ALWAYS = '9999-12-31T00:00:00.000Z';

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);

/** The people a system-message preview names. */
const systemPeople = (rows: ChatRow[]): string[] =>
  rows.flatMap((r) => (r.last_kind === 'system' ? [r.last_meta?.actorId ?? '', ...(r.last_meta?.userIds ?? [])] : []))
    .filter(Boolean);

/** The other person of each direct chat (Backend-42 block checks). */
const otherUsers = (rows: ChatRow[]): string[] =>
  rows.flatMap((r) => (r.kind === 'direct' && r.other_user_id ? [r.other_user_id] : []));

/** `{a,b}`: Drizzle would spread a JS array into `($1, $2)`. */
const uuidArray = (ids: readonly string[]) => `{${ids.join(',')}}`;

/**
 * Chats (Backend-36, UserStory-13).
 *
 * Reads go through row-level security (0036): a member sees the messages of
 * their window in a chat and nothing else; a stranger gets the same 404 as a
 * chat that does not exist. Who is in a chat changes only through the
 * SECURITY DEFINER functions, which apply D-18. Names and avatars of other
 * people come from `app_chat_people()` / `app_chat_list()`, which show only
 * people the caller shares a vault or a chat with.
 *
 * After a write commits, an event goes to {@link ChatEvents} for the
 * WebSocket fan-out (Backend-37) and push (Backend-38).
 */
@Injectable()
export class ChatsService {
  private readonly log = new Logger(ChatsService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    private readonly events: ChatEvents,
    private readonly presence: PresenceService,
  ) {}

  // ─── The chat list ──────────────────────────────────────────────────────

  async list(dto: ListChatsDto) {
    let before: [string, string] | null = null;
    if (dto.cursor) {
      const [at, id] = decodeCursor(dto.cursor, ['s', 's']) as [string, string];
      before = [at, id];
    }

    const { rows, people, blocks, ticks } = await this.db.tx(async (tx) => {
      const result = await tx.execute<ChatRow>(sql`
        SELECT * FROM app_chat_list(${before?.[0] ?? null}::timestamptz, ${before?.[1] ?? null}::uuid,
                                    ${dto.limit + 1}::integer, NULL::uuid)
      `);
      return {
        rows: result.rows,
        people: await this.people(tx, systemPeople(result.rows)),
        blocks: await this.blocks(tx, otherUsers(result.rows)),
        ticks: await this.lastTicks(tx, result.rows),
      };
    });

    const page = rows.slice(0, dto.limit);
    const last = page.at(-1);
    return {
      items: await Promise.all(page.map((r) => this.presentChat(r, people, blocks, ticks))),
      nextCursor:
        rows.length > dto.limit && last ? encodeCursor([iso(last.sort_at)!, last.id]) : null,
    };
  }

  /** One chat: the list row plus its current members, for the chat header and group info. */
  async get(chatId: string) {
    const chat = await this.db.tx(async (tx) => {
      const chat = await this.chatRow(tx, chatId);
      const members = await tx.execute<{ user_id: string; role: string; joined_at: Date | string }>(sql`
        SELECT cm.user_id, cm.role, cm.joined_at
          FROM conversation_members cm
         WHERE cm.conversation_id = ${chatId} AND cm.left_at IS NULL
         ORDER BY cm.role, cm.joined_at, cm.user_id
      `);
      const people = await this.people(tx, [
        ...members.rows.map((m) => m.user_id),
        ...systemPeople([chat]),
      ]);
      const blocks = await this.blocks(tx, otherUsers([chat]));
      const ticks = await this.lastTicks(tx, [chat]);
      // Backend-47: relation (for the Message / Request button), our direct
      // chat with each member, and their About. Blocked either way: "none", no About.
      const relations = await tx.execute<{
        user_id: string; relation: string; direct_chat_id: string | null; about: string | null;
      }>(sql`SELECT * FROM app_chat_member_relations(${chatId}::uuid)`);
      const relationOf = new Map(relations.rows.map((r) => [r.user_id, r]));
      return {
        ...(await this.presentChat(chat, people, blocks, ticks)),
        members: members.rows.map((m) => ({
          ...(people.get(m.user_id) ?? this.unknown(m.user_id)),
          role: m.role,
          joinedAt: iso(m.joined_at),
          about: relationOf.get(m.user_id)?.about ?? null,
          /** self | family | connected | requested | incoming | none */
          relation: relationOf.get(m.user_id)?.relation ?? 'none',
          directChatId: relationOf.get(m.user_id)?.direct_chat_id ?? null,
        })),
      };
    });
    // Backend-37: who has the app open right now. A deleted user is never online.
    const online = await this.presence.online(chat.members.map((m) => m.id));
    return {
      ...chat,
      members: chat.members.map(({ hidden, ...m }) => ({ ...m, online: !m.deleted && !hidden && online.has(m.id) })),
    };
  }

  // ─── Starting and changing chats ────────────────────────────────────────

  async openDirect(dto: OpenDirectDto) {
    const opened = await chatErrors(() =>
      this.db.tx((tx) =>
        tx.execute<{ chat_id: string; is_new: boolean }>(sql`
          SELECT * FROM app_chat_open_direct(${dto.userId ?? null}::uuid,
                                             ${dto.email ?? null}::citext,
                                             ${dto.phone ?? null}::varchar)
        `),
      ),
    );
    const row = opened.rows[0];
    // Unknown or yourself: 404. A live account the caller may not message
    // directly is 403 (raised by the function, D-19): send a chat request.
    if (!row) throw new NotFoundException();
    return { created: row.is_new, chat: await this.get(row.chat_id) };
  }

  /**
   * Family and connected people join at once; anyone else gets a group invite
   * in their Requests (Backend-39) and sees nothing until they accept.
   */
  async createGroup(dto: CreateGroupDto) {
    const created = await chatErrors(() =>
      this.db.tx(async (tx) => {
        if (dto.avatarMediaId) await this.assertAvatar(tx, dto.avatarMediaId);
        const result = await tx.execute<{
          chat_id: string; added: string[]; invited: string[]; invite_ids: string[];
        }>(sql`
          SELECT * FROM app_chat_create_group(${dto.title}, ${uuidArray(dto.memberIds)}::uuid[],
                                              ${dto.avatarMediaId ?? null}::uuid)
        `);
        return result.rows[0]!;
      }),
    );
    const chat = await this.get(created.chat_id);
    this.publishUpdate(created.chat_id, chat.members.map((m) => m.id));
    this.publishInvites(created.chat_id, created.invited, created.invite_ids);
    return { ...chat, addedIds: created.added, invitedIds: created.invited };
  }

  async updateGroup(chatId: string, dto: UpdateGroupDto) {
    await chatErrors(() =>
      this.db.tx(async (tx) => {
        if (dto.avatarMediaId) await this.assertAvatar(tx, dto.avatarMediaId);
        await tx.execute(sql`
          SELECT app_chat_update_group(${chatId}, ${dto.title !== undefined}, ${dto.title ?? null},
                                       ${dto.avatarMediaId !== undefined},
                                       ${dto.avatarMediaId ?? null}::uuid)
        `);
      }),
    );
    const chat = await this.get(chatId);
    this.publishUpdate(chatId, chat.members.map((m) => m.id));
    return chat;
  }

  /**
   * `added` stays the count (Backend-36); `addedIds` joined now, `invitedIds`
   * got (or already had) a group invite (Backend-39).
   */
  async addMembers(chatId: string, dto: AddMembersDto) {
    const result = await chatErrors(() =>
      this.db.tx((tx) =>
        tx.execute<{ added: string[]; invited: string[]; new_invited: string[]; invite_ids: string[] }>(sql`
          SELECT * FROM app_chat_add_members(${chatId}, ${uuidArray(dto.userIds)}::uuid[])
        `),
      ),
    );
    const row = result.rows[0]!;
    const chat = await this.get(chatId);
    this.publishUpdate(chatId, chat.members.map((m) => m.id));
    this.publishInvites(chatId, row.new_invited, row.invite_ids);
    return { added: row.added.length, addedIds: row.added, invitedIds: row.invited, chat };
  }

  /** Remove someone (admin), or leave (`userId` = the caller). */
  async removeMember(chatId: string, userId: string) {
    const before = await this.liveMembers(chatId);
    await chatErrors(() =>
      this.db.tx((tx) => tx.execute(sql`SELECT app_chat_remove_member(${chatId}, ${userId})`)),
    );
    this.publishUpdate(chatId, before);
  }

  /**
   * Backend-47: make someone a group admin, or dismiss them (yourself too).
   * Admins only; the last admin cannot be dismissed (409). The same role
   * again changes nothing: no system message, no event.
   */
  async setRole(chatId: string, userId: string, dto: SetRoleDto) {
    const result = await chatErrors(() =>
      this.db.tx((tx) =>
        tx.execute<{ changed: boolean }>(sql`
          SELECT app_chat_set_role(${chatId}, ${userId}, ${dto.role}) AS changed
        `),
      ),
    );
    const chat = await this.get(chatId);
    if (result.rows[0]?.changed) this.publishUpdate(chatId, chat.members.map((m) => m.id));
    return { chat };
  }

  async mute(chatId: string, dto: MuteDto) {
    const until = dto.until === 'always' ? ALWAYS : dto.until;
    const result = await this.db.tx((tx) =>
      tx.execute<{ muted_until: Date | string | null }>(sql`
        UPDATE conversation_members
           SET muted_until = ${until}::timestamptz
         WHERE conversation_id = ${chatId} AND user_id = app_current_user()
        RETURNING muted_until
      `),
    );
    if (!result.rows[0]) throw new NotFoundException();
    return this.muteState(result.rows[0].muted_until);
  }

  // ─── Messages ───────────────────────────────────────────────────────────

  /**
   * `before`: older than that message, newest first (scrolling up).
   * `after`: newer than that message, oldest first (catching up after a
   * reconnect, Backend-37). Neither: the newest page.
   */
  async messages(chatId: string, dto: ListMessagesDto) {
    if (dto.around) return this.messagesAround(chatId, dto.around, dto.limit);
    return this.db.tx(async (tx) => {
      await this.assertInChat(tx, chatId);

      const ascending = Boolean(dto.after);
      const where = sql`m.conversation_id = ${chatId}
        ${dto.before ? sql`AND m.id < ${dto.before}::uuid` : sql``}
        ${dto.after ? sql`AND m.id > ${dto.after}::uuid` : sql``}`;
      const result = await tx.execute<MessageRow>(messageSql(where, ascending, dto.limit + 1));

      const page = result.rows.slice(0, dto.limit);
      const items = await this.presentMessages(tx, page);
      const more = result.rows.length > dto.limit;
      return {
        items,
        // Pass back as `before` (newest-first pages) or `after` (catch-up).
        nextCursor: more ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  /**
   * Backend-41, "jump to": the page with `around` in the middle, newest first
   * like every page. Older messages continue with `before = nextCursor`,
   * newer ones with `after = <first item's id>`. 404 when the message is not
   * in this chat or the caller cannot see it (outside their window, or
   * deleted for them).
   */
  private async messagesAround(chatId: string, around: string, limit: number) {
    return this.db.tx(async (tx) => {
      await this.assertInChat(tx, chatId);
      const target = await tx.execute(sql`
        SELECT 1 FROM messages m
         WHERE m.id = ${around} AND m.conversation_id = ${chatId}
           AND NOT EXISTS (SELECT 1 FROM message_hidden h
                            WHERE h.message_id = m.id AND h.user_id = app_current_user())
      `);
      if (!target.rows[0]) throw new NotFoundException();

      // The target and the newer half, then the older half: target in the middle.
      const olderCount = Math.floor((limit - 1) / 2);
      const newerCount = limit - olderCount;
      const [newer, older] = [
        await tx.execute<MessageRow>(
          messageSql(sql`m.conversation_id = ${chatId} AND m.id >= ${around}::uuid`, true, newerCount + 1),
        ),
        await tx.execute<MessageRow>(
          messageSql(sql`m.conversation_id = ${chatId} AND m.id < ${around}::uuid`, false, olderCount + 1),
        ),
      ];
      const hasNewer = newer.rows.length > newerCount;
      const hasOlder = older.rows.length > olderCount;
      const olderPage = older.rows.slice(0, olderCount);
      const rows = [...newer.rows.slice(0, newerCount).reverse(), ...olderPage];

      return {
        items: await this.presentMessages(tx, rows),
        nextCursor: hasOlder ? (olderPage.at(-1)?.id ?? around) : null,
        hasOlder,
        hasNewer,
      };
    });
  }

  async send(chatId: string, dto: SendMessageDto) {
    const { message, members, isNew } = await chatErrors(() =>
      this.db.tx(async (tx) => {
        await this.assertMember(tx, chatId);
        // Backend-42: a direct chat with a block either way takes no messages.
        const blocked = await tx.execute<{ b: boolean }>(sql`SELECT app_chat_send_blocked(${chatId}) AS b`);
        if (blocked.rows[0]?.b) throw chatBlocked();
        await this.assertNotFlooding(tx);

        let snapshot: Record<string, unknown> | null = null;
        if (dto.replyToId && dto.replyToChatId && dto.replyToChatId !== chatId) {
          snapshot = await this.privateQuote(tx, chatId, dto.replyToChatId, dto.replyToId);
        } else if (dto.replyToId) {
          const target = await tx.execute(sql`
            SELECT 1 FROM messages WHERE id = ${dto.replyToId} AND conversation_id = ${chatId}
          `);
          if (!target.rows[0]) throw this.unprocessable('replyToId', 'is not a message in this chat');
        }
        const meta = await this.attachmentMeta(tx, chatId, dto);

        const inserted = await tx.execute<{ id: string }>(sql`
          INSERT INTO messages (id, conversation_id, sender_id, client_id, kind, body, media_id, reply_to_id, meta,
                                reply_snapshot)
          VALUES (uuid_generate_v7(), ${chatId}, app_current_user(), ${dto.clientId}, ${dto.kind},
                  ${dto.body?.trim() ? dto.body : null}, ${dto.mediaId ?? null}, ${dto.replyToId ?? null},
                  ${meta ? JSON.stringify(meta) : null}::jsonb,
                  ${snapshot ? JSON.stringify(snapshot) : null}::jsonb)
          ON CONFLICT (sender_id, client_id) DO NOTHING
          RETURNING id
        `);

        let id = inserted.rows[0]?.id;
        if (id) {
          // Push for members who are not in the app (Backend-38), queued in
          // the same transaction so a sent message is never left un-notified.
          await tx.execute(sql`
            INSERT INTO scheduled_jobs (id, kind, run_at, payload, state)
            VALUES (uuid_generate_v7(), 'chat_push', now(),
                    ${JSON.stringify({ messageId: id })}::jsonb, 'pending')
          `);
        } else {
          // A retry: the same clientId is the same message, once.
          const existing = await tx.execute<{ id: string; conversation_id: string }>(sql`
            SELECT id, conversation_id FROM messages
             WHERE sender_id = app_current_user() AND client_id = ${dto.clientId}
          `);
          const row = existing.rows[0];
          if (!row || row.conversation_id !== chatId) {
            throw new ConflictException('clientId was already used for another message');
          }
          id = row.id;
        }

        const row = await tx.execute<MessageRow>(messageSql(sql`m.id = ${id}`, false, 1));
        const [message] = await this.presentMessages(tx, row.rows);
        return { message: message!, members: await this.liveMembersIn(tx, chatId), isNew: Boolean(inserted.rows[0]) };
      }),
    );

    if (isNew) {
      this.events.publish({
        type: 'message.new',
        chatId,
        userIds: members,
        senderId: ActorContext.userId() ?? '',
        // Neutral for every reader: the status is the sender's alone, and so
        // is a contact card's relation (GET messages has each reader's own).
        message: {
          ...message,
          mine: undefined,
          status: undefined,
          contact: message.contact && 'relation' in message.contact ? { ...message.contact, relation: null } : message.contact,
        },
      });
    }
    return message;
  }

  // ─── Backend-54: edit, reactions, stars ────────────────────────────────

  /**
   * `PATCH /messages/{id}`: my text (or photo/video caption) within
   * EDIT_WINDOW. The same text again: 200 and no event. Reply quotes, the
   * chat list and search read the new text; no second push.
   */
  async editMessage(messageId: string, dto: EditMessageDto) {
    const result = await chatErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ chat_id: string; changed: boolean; edited_at: Date | string | null }>(sql`
          SELECT * FROM app_chat_edit_message(${messageId}::uuid, ${dto.body}, ${EDIT_WINDOW}::interval)
        `);
        const row = r.rows[0]!;
        const found = await tx.execute<MessageRow>(messageSql(sql`m.id = ${messageId}`, false, 1));
        const [message] = await this.presentMessages(tx, found.rows);
        return { row, message: message!, members: row.changed ? await this.liveMembersIn(tx, row.chat_id) : [] };
      }),
    );
    if (result.row.changed) {
      this.events.publish({
        type: 'message.edited',
        chatId: result.row.chat_id,
        userIds: result.members,
        messageId,
        body: result.message.text ?? dto.body,
        editedAt: iso(result.row.edited_at)!,
      });
    }
    return result.message;
  }

  /**
   * `PUT /messages/{id}/reaction { emoji }` (emoji) and `DELETE` (null): one
   * reaction per person, a new one replaces mine. Returns the message's
   * reactions as I see them; every member gets `message.reaction` with their
   * own `mine`.
   */
  async react(messageId: string, emoji: string | null) {
    const result = await chatErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ chat_id: string }>(sql`
          SELECT app_chat_react(${messageId}::uuid, ${emoji}::varchar) AS chat_id
        `);
        const chatId = r.rows[0]!.chat_id;
        const groups = await tx.execute<{ emoji: string; n: number; users: string[] }>(sql`
          SELECT emoji, count(*)::integer AS n, array_agg(user_id) AS users
            FROM message_reactions
           WHERE message_id = ${messageId}
           GROUP BY emoji
           ORDER BY n DESC, min(created_at), emoji
        `);
        return { chatId, groups: groups.rows, members: await this.liveMembersIn(tx, chatId) };
      }),
    );
    const as = (userId: string | null): Reaction[] =>
      result.groups.map((g) => ({ emoji: g.emoji, count: Number(g.n), mine: userId !== null && g.users.includes(userId) }));
    for (const member of result.members) {
      this.events.publish({
        type: 'message.reaction',
        chatId: result.chatId,
        userIds: [member],
        messageId,
        reactions: as(member),
      });
    }
    return { reactions: as(ActorContext.userId() ?? null) };
  }

  /** `GET /messages/{id}/reactions`: who reacted with what, me first, then newest first. */
  async reactionsList(messageId: string) {
    const me = ActorContext.userId();
    const { rows, people } = await this.db.tx(async (tx) => {
      await this.visibleMessage(tx, messageId);
      const r = await tx.execute<{ user_id: string; emoji: string }>(sql`
        SELECT user_id, emoji FROM message_reactions
         WHERE message_id = ${messageId}
         ORDER BY (user_id = app_current_user()) DESC, created_at DESC, user_id
      `);
      return { rows: r.rows, people: await this.people(tx, r.rows.map((x) => x.user_id)) };
    });
    return {
      items: rows.map((r) => {
        const p = people.get(r.user_id);
        return {
          userId: r.user_id,
          name: r.user_id === me ? 'You' : (p?.name ?? null),
          avatarUrl: p?.avatarUrl ?? null,
          emoji: r.emoji,
        };
      }),
    };
  }

  /**
   * `PUT /messages/{id}/star`: private to me, idempotent. A message I cannot
   * see (outside my window, cleared, deleted for me) is 404; a deleted one 409;
   * a system line 400.
   */
  async star(messageId: string) {
    await this.db.tx(async (tx) => {
      const m = await this.visibleMessage(tx, messageId);
      if (m.kind === 'system') throw this.invalid('messageId', 'a system message cannot be starred');
      if (m.deleted_for_everyone) {
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'message_deleted', message: 'This message was deleted' });
      }
      await tx.execute(sql`
        INSERT INTO message_stars (user_id, message_id) VALUES (app_current_user(), ${messageId})
        ON CONFLICT DO NOTHING
      `);
    });
  }

  /** `DELETE /messages/{id}/star`: idempotent, whether or not it was starred. */
  async unstar(messageId: string) {
    await this.db.tx((tx) =>
      tx.execute(sql`DELETE FROM message_stars WHERE user_id = app_current_user() AND message_id = ${messageId}`),
    );
  }

  /**
   * `GET /messages/starred` (every chat) and `GET /chats/{id}/messages/starred`:
   * newest star first, keyset cursor. A message I can no longer see is left
   * out (the messages policy, Delete for me), as is one deleted for everyone.
   */
  async starred(dto: StarredDto, chatId?: string) {
    let after: [string, string] | null = null;
    if (dto.cursor) after = decodeCursor(dto.cursor, ['s', 's']) as [string, string];
    const { page, more, titles, items } = await this.db.tx(async (tx) => {
      if (chatId) await this.assertInChat(tx, chatId);
      const r = await tx.execute<MessageRow & { starred_at: Date | string }>(sql`
        SELECT ${messageColumns}, s.created_at AS starred_at
          FROM message_stars s
          JOIN messages m ON m.id = s.message_id
          LEFT JOIN media_assets a ON a.id = m.media_id AND a.deleted_at IS NULL
         WHERE s.user_id = app_current_user()
           AND NOT m.deleted_for_everyone
           AND NOT EXISTS (SELECT 1 FROM message_hidden h
                            WHERE h.message_id = m.id AND h.user_id = app_current_user())
           ${chatId ? sql`AND m.conversation_id = ${chatId}` : sql``}
           ${after ? sql`AND (s.created_at, s.message_id) < (${after[0]}::timestamptz, ${after[1]}::uuid)` : sql``}
         ORDER BY s.created_at DESC, s.message_id DESC
         LIMIT ${dto.limit + 1}
      `);
      const page = r.rows.slice(0, dto.limit);
      const titles = new Map<string, string | null>();
      for (const id of new Set(page.map((m) => m.conversation_id))) {
        const c = await tx.execute<ChatRow>(sql`SELECT * FROM app_chat_list(NULL::timestamptz, NULL::uuid, 1, ${id}::uuid)`);
        const row = c.rows[0];
        titles.set(id, row ? (row.kind === 'group' ? row.title : row.other_deleted ? 'Deleted user' : row.other_name) : null);
      }
      return { page, more: r.rows.length > dto.limit, titles, items: await this.presentMessages(tx, page) };
    });
    const last = page.at(-1);
    return {
      items: items.map((m) => ({ ...m, chatTitle: titles.get(m.chatId) ?? null })),
      nextCursor: more && last ? encodeCursor([iso(last.starred_at)!, last.id]) : null,
    };
  }

  async markRead(chatId: string, upTo: string) {
    return this.movePointer(chatId, upTo, 'read');
  }

  async markDelivered(chatId: string, upTo: string) {
    return this.movePointer(chatId, upTo, 'delivered');
  }

  async deleteMessage(messageId: string, scope: 'me' | 'everyone') {
    if (scope === 'everyone') {
      const result = await chatErrors(() =>
        this.db.tx(async (tx) => {
          const r = await tx.execute<{ chat_id: string }>(sql`
            SELECT app_chat_delete_for_everyone(${messageId}::uuid, ${DELETE_FOR_EVERYONE_WINDOW}::interval) AS chat_id
          `);
          const chatId = r.rows[0]!.chat_id;
          return { chatId, members: await this.liveMembersIn(tx, chatId) };
        }),
      );
      this.events.publish({
        type: 'message.deleted',
        chatId: result.chatId,
        userIds: result.members,
        messageId,
        messageIds: [messageId],
      });
      return;
    }

    await this.db.tx(async (tx) => {
      const visible = await tx.execute(sql`SELECT 1 FROM messages WHERE id = ${messageId}`);
      if (!visible.rows[0]) throw new NotFoundException();
      await tx.execute(sql`
        INSERT INTO message_hidden (user_id, message_id)
        VALUES (app_current_user(), ${messageId})
        ON CONFLICT DO NOTHING
      `);
    });
  }

  /**
   * `POST /messages/delete` (Backend-44): up to 100 at once. "me": each one I
   * can read is hidden for me; the rest come back as not_found. "everyone":
   * all or nothing — any id not mine, past the window or not found refuses the
   * whole call (409 with the list). One `message.deleted` event per chat.
   */
  async deleteMany(dto: DeleteManyDto) {
    const ids = [...new Set(dto.ids)];
    if (dto.for === 'me') {
      const visible = await this.db.tx(async (tx) => {
        const r = await tx.execute<{ id: string }>(sql`
          SELECT id FROM messages WHERE id = ANY (${uuidArray(ids)}::uuid[])
        `);
        const found = new Set(r.rows.map((x) => x.id));
        if (found.size > 0) {
          await tx.execute(sql`
            INSERT INTO message_hidden (user_id, message_id)
            SELECT app_current_user(), unnest(${uuidArray([...found])}::uuid[])
            ON CONFLICT DO NOTHING
          `);
        }
        return found;
      });
      return {
        deleted: ids.filter((id) => visible.has(id)),
        failed: ids.filter((id) => !visible.has(id)).map((id) => ({ id, reason: 'not_found' })),
      };
    }

    const result = await chatErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ message_id: string; chat_id: string | null; reason: string | null }>(sql`
          SELECT * FROM app_chat_delete_for_everyone(${uuidArray(ids)}::uuid[], ${DELETE_FOR_EVERYONE_WINDOW}::interval)
        `);
        const failed = r.rows.filter((x) => x.reason).map((x) => ({ id: x.message_id, reason: x.reason! }));
        if (failed.length > 0) return { failed, byChat: new Map<string, { ids: string[]; members: string[] }>() };
        const byChat = new Map<string, { ids: string[]; members: string[] }>();
        for (const x of r.rows) {
          const entry = byChat.get(x.chat_id!) ?? { ids: [], members: [] };
          entry.ids.push(x.message_id);
          byChat.set(x.chat_id!, entry);
        }
        for (const [chatId, entry] of byChat) entry.members = await this.liveMembersIn(tx, chatId);
        return { failed, byChat };
      }),
    );

    if (result.failed.length > 0) {
      throw new ConflictException({
        statusCode: HttpStatus.CONFLICT,
        code: 'not_deletable_for_everyone',
        message: 'Some messages cannot be deleted for everyone; nothing was deleted',
        deleted: [],
        failed: result.failed,
      });
    }
    for (const [chatId, entry] of result.byChat) {
      this.events.publish({
        type: 'message.deleted',
        chatId,
        userIds: entry.members,
        messageId: entry.ids[0]!,
        messageIds: entry.ids,
      });
    }
    return { deleted: ids, failed: [] };
  }

  /**
   * `POST /chats/{id}/clear` and `DELETE /chats/{id}?for=me` (Backend-44): for
   * me only. Messages until now are gone for me everywhere (list, search,
   * media, unread); a deleted chat also leaves my chat list until a newer
   * message reaches me. A group must be left first (409 must_leave_first).
   */
  async clearChat(chatId: string, hide: boolean) {
    const clearedAt = await chatErrors(() =>
      this.db.tx(async (tx) => {
        const r = await tx.execute<{ at: Date | string }>(sql`SELECT app_chat_clear(${chatId}::uuid, ${hide}) AS at`);
        return iso(r.rows[0]!.at)!;
      }),
    );
    const me = ActorContext.userId();
    if (me) {
      // My other phones and tabs empty the chat (or drop it) too.
      this.events.publish({ type: 'chat.cleared', chatId, userIds: [me], clearedAt, deleted: hide });
    }
  }

  async contacts(dto: ContactsDto) {
    const { result, blocks } = await this.db.tx(async (tx) => {
      const result = await tx.execute<{ id: string; name: string; username: string; avatar_key: string | null; via: string }>(sql`
        SELECT * FROM app_chat_contacts(${dto.q ?? null}::text, ${dto.limit}::integer)
      `);
      return { result, blocks: await this.blocks(tx, result.rows.map((r) => r.id)) };
    });
    return {
      // Backend-42: nobody to start a chat with across a block, either way.
      items: await Promise.all(
        result.rows.filter((r) => !blocks.has(r.id)).map(async (r) => ({
          id: r.id,
          name: r.name,
          username: r.username,
          avatarUrl: r.avatar_key ? await this.sign(r.avatar_key) : null,
          /** `family` (a shared vault), `chat` (chatted before), `contact` (exact email/phone). */
          via: r.via,
        })),
      ),
    };
  }

  /** Backend-42: `ids` without anyone who has a block with the caller (typing events). */
  async withoutBlocks(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return ids;
    const blocks = await this.db.tx((tx) => this.blocks(tx, ids));
    return ids.filter((id) => !blocks.has(id));
  }

  /**
   * Backend-48: names and photos for other features (call history), with the
   * same rules as chats: only people the caller shares a vault or chat with,
   * and no photo from someone who blocked them.
   */
  async peopleById(ids: string[]): Promise<Map<string, { id: string; name: string | null; avatarUrl: string | null }>> {
    const people = await this.db.tx((tx) => this.people(tx, [...new Set(ids)]));
    return new Map([...people].map(([id, p]) => [id, { id, name: p.name, avatarUrl: p.avatarUrl }]));
  }

  /** The people in a chat right now, for routing events (Backend-37). */
  async liveMembers(chatId: string): Promise<string[]> {
    return this.db.tx((tx) => this.liveMembersIn(tx, chatId));
  }

  // ─── Internals ──────────────────────────────────────────────────────────

  private async movePointer(chatId: string, upTo: string, which: 'read' | 'delivered') {
    const result = await this.db.tx(async (tx) => {
      const target = await tx.execute(sql`
        SELECT 1 FROM messages WHERE id = ${upTo} AND conversation_id = ${chatId}
      `);
      if (!target.rows[0]) {
        await this.assertInChat(tx, chatId);
        throw this.invalid('upToMessageId', 'is not a message in this chat');
      }
      // Ids are UUIDv7, ordered by time; a pointer only ever moves forward,
      // and reading implies delivery.
      const moved = await tx.execute<{ r: string | null; d: string | null }>(sql`
        UPDATE conversation_members
           SET last_delivered_message_id =
                 CASE WHEN last_delivered_message_id IS NULL OR last_delivered_message_id < ${upTo}::uuid
                      THEN ${upTo}::uuid ELSE last_delivered_message_id END,
               last_read_message_id =
                 CASE WHEN ${which === 'read'}
                       AND (last_read_message_id IS NULL OR last_read_message_id < ${upTo}::uuid)
                      THEN ${upTo}::uuid ELSE last_read_message_id END
         WHERE conversation_id = ${chatId} AND user_id = app_current_user()
        RETURNING last_read_message_id AS r, last_delivered_message_id AS d
      `);
      if (!moved.rows[0]) throw new NotFoundException();
      return { pointers: moved.rows[0], members: await this.liveMembersIn(tx, chatId) };
    });

    this.events.publish({
      type: 'receipt',
      chatId,
      userIds: result.members,
      userId: ActorContext.userId() ?? '',
      receipt: which,
      upToMessageId: upTo,
    });
    return {
      lastReadMessageId: result.pointers.r,
      lastDeliveredMessageId: result.pointers.d,
    };
  }

  /** A message I can read and have not deleted for me (Backend-54), else 404. */
  private async visibleMessage(tx: Tx, messageId: string) {
    const r = await tx.execute<{ kind: string; deleted_for_everyone: boolean }>(sql`
      SELECT m.kind, m.deleted_for_everyone FROM messages m
       WHERE m.id = ${messageId}
         AND NOT EXISTS (SELECT 1 FROM message_hidden h
                          WHERE h.message_id = m.id AND h.user_id = app_current_user())
    `);
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }

  /** Backend-54: each message's reactions, grouped by emoji (most used, then first used). */
  private async reactionsOf(tx: Tx, ids: string[]): Promise<Map<string, Reaction[]>> {
    const map = new Map<string, Reaction[]>();
    if (ids.length === 0) return map;
    const r = await tx.execute<{ message_id: string; emoji: string; n: number; mine: boolean }>(sql`
      SELECT message_id, emoji, count(*)::integer AS n, bool_or(user_id = app_current_user()) AS mine
        FROM message_reactions
       WHERE message_id = ANY (${uuidArray(ids)}::uuid[])
       GROUP BY message_id, emoji
       ORDER BY message_id, n DESC, min(created_at), emoji
    `);
    for (const x of r.rows) {
      const list = map.get(x.message_id) ?? [];
      list.push({ emoji: x.emoji, count: Number(x.n), mine: x.mine });
      map.set(x.message_id, list);
    }
    return map;
  }

  /** Backend-54: which of these I starred. */
  private async starsOf(tx: Tx, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const r = await tx.execute<{ message_id: string }>(sql`
      SELECT message_id FROM message_stars
       WHERE user_id = app_current_user() AND message_id = ANY (${uuidArray(ids)}::uuid[])
    `);
    return new Set(r.rows.map((x) => x.message_id));
  }

  private async chatRow(tx: Tx, chatId: string): Promise<ChatRow> {
    const result = await tx.execute<ChatRow>(sql`
      SELECT * FROM app_chat_list(NULL::timestamptz, NULL::uuid, 1, ${chatId}::uuid)
    `);
    if (!result.rows[0]) throw new NotFoundException();
    return result.rows[0];
  }

  /** The ticks of each chat's last message, where it is mine (`ticksSql`). */
  private async lastTicks(tx: Tx, rows: ChatRow[]): Promise<Map<string, Ticks>> {
    const me = ActorContext.userId();
    const ids = rows.filter((r) => r.last_id && r.last_sender_id === me).map((r) => r.last_id!);
    if (ids.length === 0) return new Map();
    const found = await tx.execute<{ id: string; status: Ticks }>(sql`
      SELECT m.id, ${ticksSql} AS status
        FROM messages m
       WHERE m.id = ANY(${`{${ids.join(',')}}`}::uuid[])
    `);
    return new Map(found.rows.map((t) => [t.id, t.status]));
  }

  private async presentChat(
    r: ChatRow,
    people: Map<string, Person>,
    blocks: Blocks = new Map(),
    ticks: Map<string, Ticks> = new Map(),
  ) {
    // Backend-42: a direct chat with someone who blocked me shows no photo.
    const avatarKey = r.kind === 'direct' && r.other_user_id && blocks.get(r.other_user_id)?.byThem ? null : r.avatar_key;
    const me = ActorContext.userId();
    const nameOf: NameOf = (id, subject) =>
      id && id === me
        ? subject ? 'You' : 'you'
        : (id && people.get(id)?.name) || (id === r.last_sender_id && r.last_sender_name) || 'Someone';

    return {
      id: r.id,
      kind: r.kind,
      title: r.kind === 'group' ? r.title : r.other_deleted ? 'Deleted user' : r.other_name,
      avatarUrl: avatarKey ? await this.sign(avatarKey) : null,
      otherUserId: r.other_user_id,
      role: r.my_role,
      /** A group the caller left or was removed from: read-only, nothing new arrives. */
      left: r.left_at !== null,
      ...this.muteState(r.muted_until),
      unreadCount: Number(r.unread_count ?? 0),
      lastMessage: r.last_id
        ? {
            id: r.last_id,
            kind: r.last_kind,
            mine: r.last_sender_id === me,
            senderName: r.last_sender_id === me ? 'You' : r.last_sender_name,
            preview: previewText(
              { kind: r.last_kind!, body: r.last_body, deleted: Boolean(r.last_deleted), meta: r.last_meta },
              nameOf,
            ),
            at: iso(r.last_at),
            /** My own last message's ticks (sent | delivered | read); null for anyone else's, a system line, or deleted. */
            status: r.last_deleted ? null : (ticks.get(r.last_id) ?? null),
          }
        : null,
      updatedAt: iso(r.sort_at),
    };
  }

  private async presentMessages(tx: Tx, rows: MessageRow[]) {
    const me = ActorContext.userId();
    const quotes = await this.replyQuotes(tx, rows);
    const ids = new Set<string>();
    for (const r of rows) {
      if (r.sender_id) ids.add(r.sender_id);
      for (const u of r.meta?.userIds ?? []) ids.add(u);
    }
    for (const q of quotes.values()) {
      if (q.meta?.actorId) ids.add(q.meta.actorId);
      for (const u of q.meta?.userIds ?? []) ids.add(u);
    }
    const people = await this.people(tx, [...ids]);
    const nameOf: NameOf = (id, subject) =>
      id && id === me ? (subject ? 'You' : 'you') : (id && people.get(id)?.name) || 'Someone';
    const [contacts, memories] = await Promise.all([this.contactCards(tx, rows), this.memoryCards(tx, rows)]);
    // Backend-54: reactions (grouped, mine = I used it) and my stars.
    const messageIds = rows.map((r) => r.id);
    const reactions = await this.reactionsOf(tx, messageIds);
    const stars = await this.starsOf(tx, messageIds);

    return Promise.all(
      rows.map(async (r) => {
        const mine = r.sender_id === me;
        const sender = r.sender_id ? (people.get(r.sender_id) ?? this.unknown(r.sender_id)) : null;
        return {
          id: r.id,
          chatId: r.conversation_id,
          clientId: mine ? r.client_id : null,
          kind: r.kind,
          text: r.deleted_for_everyone ? null : r.kind === 'system' ? systemText(r.meta, nameOf) : r.body,
          deleted: r.deleted_for_everyone,
          /** Backend-44: "You deleted this message" (only the sender can delete for everyone). */
          deletedByMe: r.deleted_for_everyone && mine,
          sender: sender && { id: sender.id, name: sender.name, avatarUrl: sender.avatarUrl },
          mine,
          /** The sender's ticks: sent ✓, delivered ✓✓, read ✓✓ blue. Others: null. */
          status: mine ? r.status : null,
          createdAt: iso(r.created_at),
          /** Backend-54: when the text was last edited ("Edited"); null if never. */
          editedAt: r.deleted_for_everyone ? null : iso(r.edited_at),
          /** Backend-54: [{ emoji, count, mine }], most used first; none on a deleted message. */
          reactions: reactions.get(r.id) ?? [],
          /** Backend-54: starred by me (private). */
          starred: stars.has(r.id),
          replyTo: await this.presentQuote(r, quotes.get(r.id), nameOf),
          media: await this.presentMedia(r),
          contact: r.kind === 'contact' && !r.deleted_for_everyone ? await this.presentContact(r, contacts) : null,
          location: r.kind === 'location' && !r.deleted_for_everyone ? (r.meta?.location ?? null) : null,
          memory: r.kind === 'memory' && !r.deleted_for_everyone ? await this.presentMemory(r, memories) : null,
        };
      }),
    );
  }

  /** Backend-44: the quotes of the replies among these messages. */
  private async replyQuotes(tx: Tx, rows: MessageRow[]): Promise<Map<string, QuoteRow>> {
    const ids = rows.filter((r) => r.reply_to_id).map((r) => r.id);
    if (ids.length === 0) return new Map();
    const result = await tx.execute<QuoteRow>(sql`SELECT * FROM app_chat_reply_quotes(${uuidArray(ids)}::uuid[])`);
    return new Map(result.rows.map((q) => [q.message_id, q]));
  }

  /**
   * Everything the app needs to draw a quote without another call (Backend-44).
   * `chatId` is set only on a private reply (the group it came from). A quote
   * of a message deleted for everyone says `deleted` and shows nothing of it.
   */
  private async presentQuote(r: MessageRow, q: QuoteRow | undefined, nameOf: NameOf) {
    if (!q) {
      return r.reply_to_id
        ? { id: r.reply_to_id, chatId: null, senderId: null, senderName: null, kind: null, text: null,
            thumbnailUrl: null, fileName: null, deleted: true, preview: DELETED_TEXT }
        : null;
    }
    const me = ActorContext.userId();
    const picture = q.thumb_key ?? (q.media_kind === 'image' ? q.storage_key : null);
    return {
      id: q.id,
      chatId: q.chat_id,
      senderId: q.sender_id,
      senderName: q.sender_id && q.sender_id === me ? 'You' : q.sender_deleted ? 'Deleted user' : q.sender_name,
      kind: q.kind,
      /** The first 200 characters of the text or caption. */
      text: q.deleted || q.kind === 'system' ? null : q.body,
      thumbnailUrl: picture && ['photo', 'video'].includes(q.kind) ? await this.sign(picture) : null,
      fileName: q.kind === 'document' || q.kind === 'audio' ? q.file_name : null,
      deleted: q.deleted,
      preview: previewText({ kind: q.kind, body: q.body, deleted: q.deleted, meta: q.meta }, nameOf),
    };
  }

  /** Backend-43: the MandM users shared as contacts in these messages, as the caller sees them. */
  private async contactCards(tx: Tx, rows: MessageRow[]): Promise<Map<string, ContactCardRow>> {
    const ids = rows.filter((r) => r.kind === 'contact' && r.meta?.contact?.userId && !r.deleted_for_everyone).map((r) => r.id);
    if (ids.length === 0) return new Map();
    const result = await tx.execute<ContactCardRow>(sql`SELECT * FROM app_chat_contact_cards(${uuidArray(ids)}::uuid[])`);
    return new Map(result.rows.map((c) => [c.message_id, c]));
  }

  private async memoryCards(tx: Tx, rows: MessageRow[]): Promise<Map<string, MemoryCardRow>> {
    const ids = rows.filter((r) => r.kind === 'memory' && !r.deleted_for_everyone).map((r) => r.id);
    if (ids.length === 0) return new Map();
    const result = await tx.execute<MemoryCardRow>(sql`SELECT * FROM app_chat_memory_cards(${uuidArray(ids)}::uuid[])`);
    return new Map(result.rows.map((c) => [c.message_id, c]));
  }

  /**
   * A contact card: a MandM user (`userId`, filled in live, with the reader's
   * relation) or a phone-book contact exactly as it was sent.
   */
  private async presentContact(r: MessageRow, cards: Map<string, ContactCardRow>) {
    const sent = r.meta?.contact;
    if (!sent) return null;
    if (!sent.userId) {
      return { userId: null, name: sent.name ?? null, phones: sent.phones ?? [], emails: sent.emails ?? [] };
    }
    const c = cards.get(r.id);
    return {
      userId: sent.userId,
      name: c ? (c.deleted ? 'Deleted user' : c.name) : (sent.name ?? null),
      username: c?.username ?? null,
      avatarUrl: c?.avatar_key ? await this.sign(c.avatar_key) : null,
      /** family | connected | requested | incoming | none | self (null in message.new). */
      relation: c ? (c.deleted ? 'none' : c.relation) : 'none',
    };
  }

  /** A shared memory's card, or `{ memoryId, unavailable: true }` once it is gone. */
  private async presentMemory(r: MessageRow, cards: Map<string, MemoryCardRow>) {
    const memoryId = r.meta?.memory?.memoryId ?? null;
    const c = cards.get(r.id);
    if (!c || !c.available) return { memoryId, unavailable: true as const };
    return {
      memoryId,
      unavailable: false as const,
      title: c.title,
      occurredAt: iso(c.occurred_at),
      coverThumbnailUrl: c.cover_thumb_key
        ? await this.sign(c.cover_thumb_key)
        : c.cover_kind === 'image' && c.cover_key ? await this.sign(c.cover_key) : null,
      mediaCount: Number(c.media_count ?? 0),
    };
  }

  private async presentMedia(r: MessageRow) {
    if (!r.media_id || !r.storage_key || r.deleted_for_everyone) return null;
    const picture = r.thumb_key ?? (r.media_kind === 'video' ? r.poster_key : r.media_kind === 'image' ? r.storage_key : null);
    // Backend-43: a document or audio file is offered under the name it was sent with.
    const isFile = r.kind === 'document' || r.kind === 'audio';
    const [url, thumbnailUrl] = await Promise.all([
      this.sign(r.storage_key, isFile ? (r.file_name ?? undefined) : undefined),
      picture ? this.sign(picture) : null,
    ]);
    return {
      id: r.media_id,
      type: isFile ? r.kind : r.media_kind === 'image' ? 'photo' : r.media_kind === 'video' ? 'video' : 'voice',
      url,
      thumbnailUrl,
      width: r.width,
      height: r.height,
      durationSeconds: r.duration_ms !== null ? Math.round(Number(r.duration_ms) / 100) / 10 : null,
      fileName: r.file_name,
      mimeType: r.mime,
      sizeBytes: r.bytes !== null ? Number(r.bytes) : null,
    };
  }

  private async people(tx: Tx, ids: string[]): Promise<Map<string, Person>> {
    const map = new Map<string, Person>();
    if (ids.length === 0) return map;
    const result = await tx.execute<{
      id: string; name: string; username: string; avatar_key: string | null;
      last_seen_at: Date | string | null; deleted: boolean;
    }>(sql`SELECT * FROM app_chat_people(${uuidArray(ids)}::uuid[])`);
    const blocks = await this.blocks(tx, result.rows.map((p) => p.id));
    for (const p of result.rows) {
      const hidden = Boolean(blocks.get(p.id)?.byThem);
      map.set(p.id, {
        id: p.id,
        name: p.deleted ? 'Deleted user' : p.name,
        username: p.deleted ? null : p.username,
        avatarUrl: !p.deleted && !hidden && p.avatar_key ? await this.sign(p.avatar_key) : null,
        lastSeenAt: hidden ? null : iso(p.last_seen_at),
        deleted: p.deleted,
        hidden,
      });
    }
    return map;
  }

  private async blocks(tx: Tx, ids: string[]): Promise<Blocks> {
    const map: Blocks = new Map();
    const unique = [...new Set(ids)];
    if (unique.length === 0) return map;
    const result = await tx.execute<{ user_id: string; by_me: boolean; by_them: boolean }>(
      sql`SELECT * FROM app_chat_blocks(${uuidArray(unique)}::uuid[])`,
    );
    for (const b of result.rows) map.set(b.user_id, { byMe: b.by_me, byThem: b.by_them });
    return map;
  }

  private unknown(id: string): Person {
    return { id, name: null, username: null, avatarUrl: null, lastSeenAt: null, deleted: false, hidden: false };
  }

  private muteState(until: Date | string | null) {
    const at = until ? new Date(until) : null;
    const muted = at !== null && at.getTime() > Date.now();
    return {
      muted,
      mutedUntil: muted ? (at!.getUTCFullYear() >= 9999 ? 'always' : at!.toISOString()) : null,
    };
  }

  private async liveMembersIn(tx: Tx, chatId: string): Promise<string[]> {
    const result = await tx.execute<{ user_id: string }>(sql`
      SELECT user_id FROM conversation_members
       WHERE conversation_id = ${chatId} AND left_at IS NULL
    `);
    return result.rows.map((r) => r.user_id);
  }

  /** Was or is in the chat (may read it). */
  private async assertInChat(tx: Tx, chatId: string) {
    const r = await tx.execute<{ w: string | null }>(sql`SELECT app_chat_window(${chatId}) AS w`);
    if (!r.rows[0]?.w) throw new NotFoundException();
  }

  /** Is in the chat now (may write to it). A former member gets 403, a stranger 404. */
  private async assertMember(tx: Tx, chatId: string) {
    const r = await tx.execute<{ role: string | null; w: string | null }>(sql`
      SELECT app_chat_role(${chatId}) AS role, app_chat_window(${chatId}) AS w
    `);
    if (!r.rows[0]?.w) throw new NotFoundException();
    if (!r.rows[0].role) {
      throw new HttpException('You are no longer in this chat', HttpStatus.FORBIDDEN);
    }
  }

  private async assertNotFlooding(tx: Tx) {
    const r = await tx.execute<{ n: number }>(sql`
      SELECT count(*)::integer AS n FROM messages
       WHERE sender_id = app_current_user()
         AND created_at > now() - make_interval(secs => ${SEND_LIMIT.seconds})
    `);
    if (Number(r.rows[0]?.n ?? 0) >= SEND_LIMIT.messages) {
      throw new HttpException(
        { statusCode: HttpStatus.TOO_MANY_REQUESTS, message: 'Too many messages, slow down a little' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** A group photo: a photo of a memory the caller can see, or their own avatar upload (BE-33). */
  private async assertAvatar(tx: Tx, mediaId: string) {
    const r = await tx.execute(sql`
      SELECT 1 FROM media_assets
       WHERE id = ${mediaId} AND deleted_at IS NULL AND kind = 'image'
         AND (purpose = 'memory' OR (purpose = 'avatar' AND owner_id = app_current_user()))
    `);
    if (!r.rows[0]) throw this.invalid('avatarMediaId', 'is not a photo you can use');
  }

  /**
   * The attachment of a message (Backend-38): uploaded by the caller for THIS
   * chat (`POST /uploads` with purpose `chat`), of the kind the message says,
   * and not attached to another message already.
   */
  private async assertChatMedia(tx: Tx, chatId: string, mediaId: string, kind: string) {
    const r = await tx.execute<{ bytes: string; duration_ms: number | null; file_name: string | null; encrypted: boolean }>(sql`
      SELECT a.bytes, a.duration_ms, a.file_name, a.encrypted FROM media_assets a
       WHERE a.id = ${mediaId}
         AND a.purpose = 'chat'
         AND a.conversation_id = ${chatId}
         AND a.owner_id = app_current_user()
         AND a.deleted_at IS NULL
         AND a.kind = ${MEDIA_FOR[kind] ?? ''}
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.media_id = a.id)
    `);
    const asset = r.rows[0];
    if (!asset) throw this.unprocessable('mediaId', `is not a ${kind} you uploaded for this chat`);
    // Backend-53: an encrypted file's key travels in an encrypted message (Backend-52), never in clear.
    if (asset.encrypted) throw this.unprocessable('mediaId', 'is an encrypted file; send it in an encrypted message');
    return asset;
  }

  /**
   * Reply privately (Backend-44): quote a message of another chat (a group) in
   * my direct chat with its sender. I must still be in that chat and see the
   * message (else 404), and be allowed to chat with its sender (else 403). The
   * quote is kept as a snapshot, since the other person may not read that chat.
   */
  private async privateQuote(tx: Tx, chatId: string, fromChatId: string, messageId: string) {
    const role = await tx.execute<{ r: string | null }>(sql`SELECT app_chat_role(${fromChatId}::uuid) AS r`);
    if (!role.rows[0]?.r) throw new NotFoundException('No such message');

    const found = await tx.execute<{
      id: string; sender_id: string | null; kind: string; body: string | null; meta: MessageMeta | null;
      deleted_for_everyone: boolean; media_kind: string | null; storage_key: string | null;
      thumb_key: string | null; file_name: string | null;
    }>(sql`
      SELECT m.id, m.sender_id, m.kind, m.body, m.meta, m.deleted_for_everyone,
             a.kind AS media_kind, a.storage_key, COALESCE(a.thumb_key, a.poster_key) AS thumb_key, a.file_name
        FROM messages m
        LEFT JOIN media_assets a ON a.id = m.media_id AND a.deleted_at IS NULL
       WHERE m.id = ${messageId} AND m.conversation_id = ${fromChatId}
    `);
    const q = found.rows[0];
    if (!q) throw new NotFoundException('No such message');
    if (q.kind === 'system' || q.deleted_for_everyone || !q.sender_id) {
      throw this.unprocessable('replyToId', 'this message cannot be replied to');
    }
    if (q.sender_id === ActorContext.userId()) {
      throw this.unprocessable('replyToId', 'is your own message');
    }

    const reach = await tx.execute<{ ok: boolean }>(sql`SELECT app_chat_can_reach(${q.sender_id}::uuid) AS ok`);
    if (!reach.rows[0]?.ok) {
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        code: 'cannot_reach',
        message: 'You cannot chat with this person directly; send a chat request first',
      });
    }

    const direct = await tx.execute<{ ok: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM conversations c
          JOIN conversation_members cm ON cm.conversation_id = c.id
         WHERE c.id = ${chatId} AND c.kind = 'direct' AND cm.user_id = ${q.sender_id}
      ) AS ok
    `);
    if (!direct.rows[0]?.ok) {
      throw this.unprocessable('replyToChatId', 'reply privately in your direct chat with the sender');
    }

    const sender = (await this.people(tx, [q.sender_id])).get(q.sender_id);
    return {
      id: q.id,
      chatId: fromChatId,
      senderId: q.sender_id,
      senderName: sender?.name ?? null,
      kind: q.kind,
      text: q.body ? q.body.slice(0, 200) : null,
      meta: q.meta,
      mediaKind: q.media_kind,
      // Only a photo's own file stands in for a missing thumbnail.
      storageKey: q.media_kind === 'image' ? q.storage_key : null,
      thumbKey: q.thumb_key,
      fileName: q.file_name,
    };
  }

  /**
   * What a message keeps in `meta` besides its text (Backend-43), after
   * checking what it points at: the file is the caller's upload for this chat
   * (a voice note at most 20 MB and 15 minutes), the shared user is someone the
   * caller knows, the memory is one the caller can read (else 404).
   */
  private async attachmentMeta(tx: Tx, chatId: string, dto: SendMessageDto): Promise<MessageMeta | null> {
    if (dto.mediaId) {
      const asset = await this.assertChatMedia(tx, chatId, dto.mediaId, dto.kind);
      if (dto.kind === 'voice') {
        if (BigInt(asset.bytes) > BigInt(CHAT_UPLOAD.voiceMaxBytes)) {
          throw this.unprocessable('mediaId', 'a voice note may not exceed 20 MB');
        }
        if (Number(asset.duration_ms ?? 0) > CHAT_UPLOAD.voiceMaxMs) {
          throw this.unprocessable('mediaId', 'a voice note may be at most 15 minutes');
        }
      }
      if (dto.kind === 'document' || dto.kind === 'audio') {
        return { file: { name: asset.file_name ?? (dto.kind === 'audio' ? 'Audio' : 'Document') } };
      }
      return null;
    }

    if (dto.contact) {
      if ('userId' in dto.contact) {
        const person = (await this.people(tx, [dto.contact.userId])).get(dto.contact.userId);
        if (!person || person.deleted) {
          throw this.unprocessable('contact.userId', 'is not someone you know on MandM');
        }
        return { contact: { userId: person.id, name: person.name ?? undefined } };
      }
      return { contact: { name: dto.contact.name, phones: dto.contact.phones, emails: dto.contact.emails } };
    }

    if (dto.location) {
      const l = dto.location;
      return { location: { lat: l.lat, lng: l.lng, name: l.name || null, address: l.address || null } };
    }

    if (dto.memoryId) {
      // RLS: a memory in a vault the caller is in, else it does not exist.
      const memory = await tx.execute<{ id: string; title: string | null }>(sql`
        SELECT id, title FROM memories WHERE id = ${dto.memoryId} AND deleted_at IS NULL
      `);
      const m = memory.rows[0];
      if (!m) throw new NotFoundException('No such memory');
      return { memory: { memoryId: m.id, title: m.title } };
    }
    return null;
  }

  /**
   * `GET /messages/{id}/memory` (Backend-43): the memory shared in a message,
   * read-only, for anyone who can read the message (not the vault). 404 when
   * the caller cannot read it, 410 once the memory is deleted or its sender
   * has left the vault.
   */
  async sharedMemory(messageId: string) {
    const row = await this.db.tx(async (tx) => {
      const r = await tx.execute<{
        available: boolean; memory_id: string | null; title: string | null; occurred_at: Date | string | null;
        note: string | null; vault_name: string | null; cover_media_id: string | null;
        media: { id: string; kind: string; storageKey: string; thumbKey: string | null;
                 width: number | null; height: number | null; durationMs: number | null }[];
      }>(sql`SELECT * FROM app_chat_shared_memory(${messageId}::uuid)`);
      return r.rows[0];
    });
    if (!row) throw new NotFoundException();
    if (!row.available) {
      throw new HttpException(
        { statusCode: HttpStatus.GONE, code: 'memory_unavailable', message: 'This memory is no longer available' },
        HttpStatus.GONE,
      );
    }
    const media = await Promise.all(
      row.media.map(async (a) => ({
        id: a.id,
        kind: a.kind,
        url: await this.sign(a.storageKey),
        thumbnailUrl: a.thumbKey ? await this.sign(a.thumbKey) : a.kind === 'image' ? await this.sign(a.storageKey) : null,
        width: a.width,
        height: a.height,
        durationSeconds: a.durationMs !== null ? Math.round(Number(a.durationMs) / 100) / 10 : null,
      })),
    );
    const cover = media.find((m) => m.id === row.cover_media_id) ?? media.find((m) => m.kind === 'image' || m.kind === 'video');
    return {
      memoryId: row.memory_id,
      title: row.title,
      occurredAt: iso(row.occurred_at),
      text: row.note,
      coverUrl: cover ? (cover.kind === 'image' ? cover.url : cover.thumbnailUrl) : null,
      media,
      vaultName: row.vault_name,
    };
  }

  private invalid(field: string, message: string) {
    return new BadRequestException({ message: 'Validation failed', errors: [{ field, message }] });
  }

  /** A message that cannot be sent as given (Backend-43): 422, as the send body's own checks. */
  private unprocessable(field: string, message: string) {
    return new UnprocessableEntityException({ message: 'Validation failed', errors: [{ field, message }] });
  }

  private publishUpdate(chatId: string, userIds: string[]) {
    this.events.publish({ type: 'chat.updated', chatId, userIds });
  }

  /** New group invites, one event each (`invitees[i]` got `requestIds[i]`). */
  private publishInvites(chatId: string, invitees: string[], requestIds: string[]) {
    const from = ActorContext.userId() ?? '';
    invitees.forEach((userId, i) => {
      const requestId = requestIds[i];
      if (!requestId) return;
      this.events.publish({
        type: 'chat_request.created',
        userIds: [userId],
        requestId,
        kind: 'group',
        fromUserId: from,
        chatId,
      });
    });
  }

  /** A broken avatar or attachment is a missing picture, not a failed screen. */
  private async sign(key: string, fileName?: string): Promise<string | null> {
    try {
      return (await this.storage.presignDownload(key, undefined, fileName)).url;
    } catch (error) {
      this.log.warn(`chat URL not signed: ${(error as Error).message}`);
      return null;
    }
  }
}

/**
 * The ticks of message `m`, for the caller's own messages (null otherwise):
 * "read" when every other current member has read it, "delivered" when every
 * one has it, else "sent". Shared by the bubbles and the chat list's last
 * message, so the two never disagree.
 */
const ticksSql = sql`
  CASE WHEN m.sender_id = app_current_user() AND m.kind <> 'system' THEN (
    SELECT CASE
             WHEN count(*) = 0 THEN 'sent'
             WHEN bool_and(COALESCE(cm.last_read_message_id >= m.id, false)) THEN 'read'
             WHEN bool_and(COALESCE(cm.last_delivered_message_id >= m.id, false)) THEN 'delivered'
             ELSE 'sent'
           END
      FROM conversation_members cm
     WHERE cm.conversation_id = m.conversation_id
       AND cm.user_id <> app_current_user()
       AND cm.left_at IS NULL
       AND cm.joined_at <= m.created_at
  ) END`;

/** The columns of a `MessageRow`, from `messages m` and `media_assets a`. */
const messageColumns = sql`
  m.id, m.conversation_id, m.client_id, m.kind, m.body, m.sender_id, m.meta,
  m.created_at, m.edited_at, m.deleted_for_everyone, m.reply_to_id,
  a.id AS media_id, a.kind AS media_kind, a.storage_key, a.thumb_key, a.poster_key,
  a.width, a.height, a.duration_ms, a.mime, a.bytes, a.file_name,
  ${ticksSql} AS status`;

/**
 * Messages with what a bubble needs: the reply it quotes, its attachment and,
 * for the caller's own messages, the ticks. A group message is "read" when
 * every other current member has read it, "delivered" when every one has it.
 * Hidden-for-me messages are left out. RLS limits all of it to the caller's
 * window in the chat.
 */
export function messageSql(where: SQL, ascending: boolean, limit: number): SQL {
  return sql`
    SELECT ${messageColumns}
      FROM messages m
      LEFT JOIN media_assets a ON a.id = m.media_id AND a.deleted_at IS NULL
     WHERE ${where}
       AND NOT EXISTS (SELECT 1 FROM message_hidden h
                        WHERE h.message_id = m.id AND h.user_id = app_current_user())
     ORDER BY m.id ${ascending ? sql`ASC` : sql`DESC`}
     LIMIT ${limit}
  `;
}
