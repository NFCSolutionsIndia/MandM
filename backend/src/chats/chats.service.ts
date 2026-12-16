import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { ActorContext } from '../db/actor-context.js';
import { DbService, type Tx } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import { ChatEvents } from './chat-events.js';
import { PresenceService } from './presence.service.js';
import { DELETED_TEXT, previewText, systemText, type NameOf, type SystemMeta } from './chat-text.js';
import {
  DELETE_FOR_EVERYONE_WINDOW,
  SEND_LIMIT,
  type AddMembersDto,
  type ContactsDto,
  type CreateGroupDto,
  type ListChatsDto,
  type ListMessagesDto,
  type MuteDto,
  type OpenDirectDto,
  type SendMessageDto,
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
  last_meta: SystemMeta | null;
  last_at: Date | string | null;
  unread_count: number;
};

type MessageRow = {
  id: string;
  conversation_id: string;
  client_id: string | null;
  kind: string;
  body: string | null;
  sender_id: string | null;
  meta: SystemMeta | null;
  created_at: Date | string;
  deleted_for_everyone: boolean;
  reply_to_id: string | null;
  r_kind: string | null;
  r_body: string | null;
  r_sender_id: string | null;
  r_deleted: boolean | null;
  r_meta: SystemMeta | null;
  media_id: string | null;
  media_kind: string | null;
  storage_key: string | null;
  thumb_key: string | null;
  poster_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  status: 'sent' | 'delivered' | 'read' | null;
};

/** What each message kind may carry as its attachment (Backend-38). */
const MEDIA_FOR: Record<string, string> = { photo: 'image', video: 'video', voice: 'audio' };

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

    const { rows, people, blocks } = await this.db.tx(async (tx) => {
      const result = await tx.execute<ChatRow>(sql`
        SELECT * FROM app_chat_list(${before?.[0] ?? null}::timestamptz, ${before?.[1] ?? null}::uuid,
                                    ${dto.limit + 1}::integer, NULL::uuid)
      `);
      return {
        rows: result.rows,
        people: await this.people(tx, systemPeople(result.rows)),
        blocks: await this.blocks(tx, otherUsers(result.rows)),
      };
    });

    const page = rows.slice(0, dto.limit);
    const last = page.at(-1);
    return {
      items: await Promise.all(page.map((r) => this.presentChat(r, people, blocks))),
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
      return {
        ...(await this.presentChat(chat, people, blocks)),
        members: members.rows.map((m) => ({
          ...(people.get(m.user_id) ?? this.unknown(m.user_id)),
          role: m.role,
          joinedAt: iso(m.joined_at),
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

        if (dto.replyToId) {
          const target = await tx.execute(sql`
            SELECT 1 FROM messages WHERE id = ${dto.replyToId} AND conversation_id = ${chatId}
          `);
          if (!target.rows[0]) throw this.invalid('replyToId', 'is not a message in this chat');
        }
        if (dto.mediaId) await this.assertChatMedia(tx, chatId, dto.mediaId, dto.kind);

        const inserted = await tx.execute<{ id: string }>(sql`
          INSERT INTO messages (id, conversation_id, sender_id, client_id, kind, body, media_id, reply_to_id)
          VALUES (uuid_generate_v7(), ${chatId}, app_current_user(), ${dto.clientId}, ${dto.kind},
                  ${dto.body?.trim() ? dto.body : null}, ${dto.mediaId ?? null}, ${dto.replyToId ?? null})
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
        // Neutral for every reader: the status is the sender's alone.
        message: { ...message, mine: undefined, status: undefined },
      });
    }
    return message;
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
            SELECT app_chat_delete_for_everyone(${messageId}, ${DELETE_FOR_EVERYONE_WINDOW}::interval) AS chat_id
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

  private async chatRow(tx: Tx, chatId: string): Promise<ChatRow> {
    const result = await tx.execute<ChatRow>(sql`
      SELECT * FROM app_chat_list(NULL::timestamptz, NULL::uuid, 1, ${chatId}::uuid)
    `);
    if (!result.rows[0]) throw new NotFoundException();
    return result.rows[0];
  }

  private async presentChat(r: ChatRow, people: Map<string, Person>, blocks: Blocks = new Map()) {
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
          }
        : null,
      updatedAt: iso(r.sort_at),
    };
  }

  private async presentMessages(tx: Tx, rows: MessageRow[]) {
    const me = ActorContext.userId();
    const ids = new Set<string>();
    for (const r of rows) {
      if (r.sender_id) ids.add(r.sender_id);
      if (r.r_sender_id) ids.add(r.r_sender_id);
      for (const u of r.meta?.userIds ?? []) ids.add(u);
    }
    const people = await this.people(tx, [...ids]);
    const nameOf: NameOf = (id, subject) =>
      id && id === me ? (subject ? 'You' : 'you') : (id && people.get(id)?.name) || 'Someone';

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
          sender: sender && { id: sender.id, name: sender.name, avatarUrl: sender.avatarUrl },
          mine,
          /** The sender's ticks: sent ✓, delivered ✓✓, read ✓✓ blue. Others: null. */
          status: mine ? r.status : null,
          createdAt: iso(r.created_at),
          replyTo: r.reply_to_id
            ? {
                id: r.reply_to_id,
                kind: r.r_kind,
                senderName: r.r_sender_id === me ? 'You' : (r.r_sender_id && people.get(r.r_sender_id)?.name) || null,
                preview: r.r_kind
                  ? previewText(
                      { kind: r.r_kind, body: r.r_body, deleted: Boolean(r.r_deleted), meta: r.r_meta },
                      nameOf,
                    )
                  : DELETED_TEXT,
              }
            : null,
          media: await this.presentMedia(r),
        };
      }),
    );
  }

  private async presentMedia(r: MessageRow) {
    if (!r.media_id || !r.storage_key || r.deleted_for_everyone) return null;
    const picture = r.thumb_key ?? (r.media_kind === 'video' ? r.poster_key : r.media_kind === 'image' ? r.storage_key : null);
    const [url, thumbnailUrl] = await Promise.all([
      this.sign(r.storage_key),
      picture ? this.sign(picture) : null,
    ]);
    return {
      id: r.media_id,
      type: r.media_kind === 'image' ? 'photo' : r.media_kind === 'video' ? 'video' : 'voice',
      url,
      thumbnailUrl,
      width: r.width,
      height: r.height,
      durationSeconds: r.duration_ms !== null ? Math.round(Number(r.duration_ms) / 100) / 10 : null,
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
    const r = await tx.execute(sql`
      SELECT 1 FROM media_assets a
       WHERE a.id = ${mediaId}
         AND a.purpose = 'chat'
         AND a.conversation_id = ${chatId}
         AND a.owner_id = app_current_user()
         AND a.deleted_at IS NULL
         AND a.kind = ${MEDIA_FOR[kind] ?? ''}
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.media_id = a.id)
    `);
    if (!r.rows[0]) throw this.invalid('mediaId', `is not a ${kind} you uploaded for this chat`);
  }

  private invalid(field: string, message: string) {
    return new BadRequestException({ message: 'Validation failed', errors: [{ field, message }] });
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
  private async sign(key: string): Promise<string | null> {
    try {
      return (await this.storage.presignDownload(key)).url;
    } catch (error) {
      this.log.warn(`chat URL not signed: ${(error as Error).message}`);
      return null;
    }
  }
}

/**
 * Messages with what a bubble needs: the reply it quotes, its attachment and,
 * for the caller's own messages, the ticks. A group message is "read" when
 * every other current member has read it, "delivered" when every one has it.
 * Hidden-for-me messages are left out. RLS limits all of it to the caller's
 * window in the chat.
 */
export function messageSql(where: SQL, ascending: boolean, limit: number): SQL {
  return sql`
    SELECT m.id, m.conversation_id, m.client_id, m.kind, m.body, m.sender_id, m.meta,
           m.created_at, m.deleted_for_everyone, m.reply_to_id,
           r.kind AS r_kind, r.body AS r_body, r.sender_id AS r_sender_id,
           r.deleted_for_everyone AS r_deleted, r.meta AS r_meta,
           a.id AS media_id, a.kind AS media_kind, a.storage_key, a.thumb_key, a.poster_key,
           a.width, a.height, a.duration_ms,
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
           ) END AS status
      FROM messages m
      LEFT JOIN messages r ON r.id = m.reply_to_id
      LEFT JOIN media_assets a ON a.id = m.media_id AND a.deleted_at IS NULL
     WHERE ${where}
       AND NOT EXISTS (SELECT 1 FROM message_hidden h
                        WHERE h.message_id = m.id AND h.user_id = app_current_user())
     ORDER BY m.id ${ascending ? sql`ASC` : sql`DESC`}
     LIMIT ${limit}
  `;
}
