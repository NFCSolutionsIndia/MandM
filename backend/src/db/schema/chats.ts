import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

import { CHAT_KIND, CHAT_ROLE, MESSAGE_KIND } from '../../shared/enums.js';
import { mediaAssets } from './archive.js';
import {
  createdAt,
  enumCheck,
  enumColumn,
  utcTimestamp,
  uuidPk,
  uuidRef,
} from './columns.js';
import { users } from './identity.js';

/**
 * Chats (Backend-36, UserStory-13): one-to-one and group conversations between
 * MandM users, like WhatsApp.
 *
 * Chats belong to PEOPLE, not to a vault: a conversation outlives any one
 * family album, and a group may mix people from different vaults. So the
 * policies (0036) are keyed on membership, through `app_chat_window()`:
 *
 *   a member reads the messages written while they were in the chat,
 *   from `joined_at` until `left_at` (or for as long as they stay).
 *
 * Creating chats and changing who is in them goes through SECURITY DEFINER
 * functions (`app_chat_open_direct`, `app_chat_create_group`,
 * `app_chat_add_members`, `app_chat_remove_member`), which apply the D-18
 * rules about who may reach whom. The API never writes membership directly.
 */

export const conversations = pgTable(
  'conversations',
  {
    id: uuidPk(),
    kind: enumColumn('kind', CHAT_KIND).notNull(),

    /** Groups only. A direct chat is titled by the other person's name. */
    title: varchar('title', { length: 100 }),
    avatarMediaId: uuidRef('avatar_media_id').references(() => mediaAssets.id, {
      onDelete: 'set null',
    }),

    createdBy: uuidRef('created_by').references(() => users.id, { onDelete: 'set null' }),

    /**
     * Direct chats only: `"<smaller user id>:<larger user id>"`, unique, so two
     * people have exactly one direct chat however both sides start it.
     */
    directKey: varchar('direct_key', { length: 73 }),

    /** Kept by a trigger on `messages`; orders the chat list. */
    lastMessageAt: utcTimestamp('last_message_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('ux_conversations_direct').on(t.directKey),
    check('ck_conversations_kind', sql.raw(enumCheck('kind', CHAT_KIND))),
    check(
      'ck_conversations_direct_key',
      sql`(${t.kind} = 'direct') = (${t.directKey} IS NOT NULL)`,
    ),
  ],
).enableRLS();

export const conversationMembers = pgTable(
  'conversation_members',
  {
    conversationId: uuidRef('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    role: enumColumn('role', CHAT_ROLE).notNull().default('member'),

    /** What this member may read: messages from `joined_at` until `left_at`. */
    joinedAt: utcTimestamp('joined_at').notNull().default(sql`now()`),
    leftAt: utcTimestamp('left_at'),

    mutedUntil: utcTimestamp('muted_until'),

    /**
     * Ticks. Message ids are UUIDv7, ordered by time, so "read up to X" is one
     * id and every message with `id <= X` counts as read. Only ever moved
     * forward.
     */
    lastReadMessageId: uuid('last_read_message_id'),
    lastDeliveredMessageId: uuid('last_delivered_message_id'),
  },
  (t) => [
    primaryKey({ name: 'pk_conversation_members', columns: [t.conversationId, t.userId] }),
    index('ix_conversation_members_user').on(t.userId),
    check('ck_conversation_members_role', sql.raw(enumCheck('role', CHAT_ROLE))),
  ],
).enableRLS();

export const messages = pgTable(
  'messages',
  {
    id: uuidPk(),
    conversationId: uuidRef('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),

    /** `set null`: a deleted account's messages stay, as "Deleted user". */
    senderId: uuidRef('sender_id').references(() => users.id, { onDelete: 'set null' }),

    /**
     * Minted by the phone. Unique per sender, so a message retried after a
     * dropped connection is the same message, never a second one.
     */
    clientId: uuid('client_id'),

    kind: enumColumn('kind', MESSAGE_KIND).notNull(),
    body: varchar('body', { length: 4000 }),
    mediaId: uuidRef('media_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
    replyToId: uuidRef('reply_to_id').references((): AnyPgColumn => messages.id, {
      onDelete: 'set null',
    }),

    /** System messages: `{ action, actorId, userIds }`. */
    meta: jsonb('meta'),

    createdAt: createdAt(),
    editedAt: utcTimestamp('edited_at'),
    deletedAt: utcTimestamp('deleted_at'),
    deletedForEveryone: boolean('deleted_for_everyone').notNull().default(false),
  },
  (t) => [
    uniqueIndex('ux_messages_client').on(t.senderId, t.clientId),
    index('ix_messages_conversation').on(t.conversationId, t.id),
    check('ck_messages_kind', sql.raw(enumCheck('kind', MESSAGE_KIND))),
  ],
).enableRLS();

/** "Delete for me": the message stays for everyone else. */
export const messageHidden = pgTable(
  'message_hidden',
  {
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    messageId: uuidRef('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ name: 'pk_message_hidden', columns: [t.userId, t.messageId] })],
).enableRLS();
