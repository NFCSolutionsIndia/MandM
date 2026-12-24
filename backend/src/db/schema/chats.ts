import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  primaryKey,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

import {
  CALL_END_REASON,
  CALL_PARTICIPANT_STATE,
  CALL_STATUS,
  CALL_TYPE,
  CHAT_KIND,
  CHAT_REQUEST_KIND,
  CHAT_REQUEST_STATUS,
  CHAT_ROLE,
  MESSAGE_KIND,
  REPORT_REASON,
  REPORT_STATUS,
  STATUS_BACKGROUND,
  STATUS_FONT,
  STATUS_KIND,
  STATUS_PRIVACY_MODE,
} from '../../shared/enums.js';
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
     * Backend-44. `cleared_at`: "Clear chat" — messages before it are gone for
     * this member (the reading window starts here). `hidden_at`: "Delete chat" —
     * left out of the chat list until a message newer than it reaches them.
     */
    clearedAt: utcTimestamp('cleared_at'),
    hiddenAt: utcTimestamp('hidden_at'),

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

    /**
     * System messages: `{ action, actorId, userIds }`. Backend-43: a
     * `contact`, `location` or `memory` message keeps its card here
     * (`{ contact }`, `{ location }`, `{ memory: { memoryId, title } }`).
     */
    meta: jsonb('meta'),

    /**
     * The URLs in a text message (Backend-41, the Links tab), taken out by
     * `app_chat_links(body)` when the message is sent; null when there are none.
     */
    links: text('links').array(),

    /**
     * A private reply (Backend-44): the quoted group message as it was, so the
     * other person sees the quote without reading the group.
     */
    replySnapshot: jsonb('reply_snapshot'),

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

/**
 * Emoji reactions (Backend-54): one per person per message, a new one
 * replaces it. Readable by whoever can read the message; written only by
 * `app_chat_react()` (0050). Gone with the message when it is deleted for
 * everyone (trigger `trg_messages_drop_extras`).
 */
export const messageReactions = pgTable(
  'message_reactions',
  {
    messageId: uuidRef('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** One emoji grapheme, e.g. "❤️" or "👍🏽" (checked by the API). */
    emoji: varchar('emoji', { length: 32 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'pk_message_reactions', columns: [t.messageId, t.userId] }),
    index('ix_message_reactions_user').on(t.userId),
  ],
).enableRLS();

/**
 * Starred messages (Backend-54): private to the person who starred them.
 * A message they can no longer see (cleared, deleted for them, outside their
 * window) drops out of their list by the messages policy.
 */
export const messageStars = pgTable(
  'message_stars',
  {
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    messageId: uuidRef('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'pk_message_stars', columns: [t.userId, t.messageId] }),
    index('ix_message_stars_list').on(t.userId, t.createdAt.desc(), t.messageId.desc()),
    index('ix_message_stars_message').on(t.messageId),
  ],
).enableRLS();

/**
 * Chat requests (Backend-39, D-19): anyone can find anyone by username, but a
 * chat with someone who is not family or already connected starts only when
 * they accept. `kind = group` is an invite into a group (`chat_id`).
 *
 * At most one OPEN direct request per pair of people, whichever way round
 * (a request back accepts the open one), and one open invite per person per
 * group. Written only by the `app_chat_request*` functions (0038).
 */
export const chatRequests = pgTable(
  'chat_requests',
  {
    id: uuidPk(),
    kind: enumColumn('kind', CHAT_REQUEST_KIND).notNull(),
    fromUser: uuidRef('from_user')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    toUser: uuidRef('to_user')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Group invites only. */
    chatId: uuidRef('chat_id').references(() => conversations.id, { onDelete: 'cascade' }),
    status: enumColumn('status', CHAT_REQUEST_STATUS).notNull().default('open'),
    /** The recipient pressed Delete: gone from their Requests, still open for the sender. */
    hiddenByRecipient: boolean('hidden_by_recipient').notNull().default(false),
    createdAt: createdAt(),
    decidedAt: utcTimestamp('decided_at'),
  },
  (t) => [
    uniqueIndex('ux_chat_requests_open_pair')
      .on(sql`least(${t.fromUser}, ${t.toUser})`, sql`greatest(${t.fromUser}, ${t.toUser})`)
      .where(sql`${t.kind} = 'direct' AND ${t.status} = 'open'`),
    uniqueIndex('ux_chat_requests_open_invite')
      .on(t.chatId, t.toUser)
      .where(sql`${t.kind} = 'group' AND ${t.status} = 'open'`),
    index('ix_chat_requests_to').on(t.toUser, t.createdAt),
    index('ix_chat_requests_from').on(t.fromUser, t.createdAt),
    check('ck_chat_requests_kind', sql.raw(enumCheck('kind', CHAT_REQUEST_KIND))),
    check('ck_chat_requests_status', sql.raw(enumCheck('status', CHAT_REQUEST_STATUS))),
    check('ck_chat_requests_group', sql`(${t.kind} = 'group') = (${t.chatId} IS NOT NULL)`),
    check('ck_chat_requests_self', sql`${t.fromUser} <> ${t.toUser}`),
  ],
).enableRLS();

/** Two people who accepted a chat request (Backend-39): they may chat directly. `user_a < user_b`. */
export const chatConnections = pgTable(
  'chat_connections',
  {
    userA: uuidRef('user_a')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userB: uuidRef('user_b')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'pk_chat_connections', columns: [t.userA, t.userB] }),
    index('ix_chat_connections_b').on(t.userB),
    check('ck_chat_connections_order', sql`${t.userA} < ${t.userB}`),
  ],
).enableRLS();

/**
 * Blocking (Backend-42, D-22 defaults). The blocked person cannot write to the
 * blocker in their direct chat, send them a chat request or add them to a
 * group, and no longer sees their photo, About, online or last seen. Neither
 * gets typing or presence events from the other. Groups both are already in
 * are unchanged. Read and written by the blocker only (0041), and through the
 * `app_user_block*` functions.
 */
export const userBlocks = pgTable(
  'user_blocks',
  {
    blockerId: uuidRef('blocker_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blockedId: uuidRef('blocked_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'pk_user_blocks', columns: [t.blockerId, t.blockedId] }),
    index('ix_user_blocks_blocked').on(t.blockedId),
    check('ck_user_blocks_not_self', sql`${t.blockerId} <> ${t.blockedId}`),
  ],
).enableRLS();

/**
 * A report of abuse (Backend-42), with the last messages the reported person
 * sent the reporter in their direct chat. Users can write one (through
 * `app_user_report`) but never read any back; an admin screen comes later.
 */
export const userReports = pgTable(
  'user_reports',
  {
    id: uuidPk(),
    reporterId: uuidRef('reporter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reportedId: uuidRef('reported_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: enumColumn('reason', REPORT_REASON).notNull(),
    note: varchar('note', { length: 500 }),
    /** Up to 5 messages, newest first; the rows themselves stay in `messages`. */
    messageIds: uuid('message_ids').array().notNull().default(sql`'{}'::uuid[]`),
    status: enumColumn('status', REPORT_STATUS).notNull().default('open'),
    createdAt: createdAt(),
  },
  (t) => [
    index('ix_user_reports_open').on(t.createdAt).where(sql`${t.status} = 'open'`),
    index('ix_user_reports_reported').on(t.reportedId),
    check('ck_user_reports_reason', sql.raw(enumCheck('reason', REPORT_REASON))),
    check('ck_user_reports_status', sql.raw(enumCheck('status', REPORT_STATUS))),
  ],
).enableRLS();

// ─── Backend-45: Status (24-hour updates) ──────────────────────────────────

/**
 * A Status update. Lives 24 hours (`expires_at`); every read filters on it.
 * Its audience is fixed when it is posted (`status_audience`), from the
 * author's Status privacy at that moment, as WhatsApp does.
 */
export const statuses = pgTable(
  'statuses',
  {
    id: uuidPk(),
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Minted by the phone: a retried post is the same update, once. */
    clientId: uuid('client_id').notNull(),
    kind: enumColumn('kind', STATUS_KIND).notNull(),
    mediaId: uuidRef('media_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
    /** A text update's words (1..700). */
    text: varchar('text', { length: 700 }),
    background: enumColumn('background', STATUS_BACKGROUND),
    font: enumColumn('font', STATUS_FONT),
    /** A photo or video's caption (max 700). */
    caption: varchar('caption', { length: 700 }),
    createdAt: createdAt(),
    expiresAt: utcTimestamp('expires_at').notNull(),
    deletedAt: utcTimestamp('deleted_at'),
  },
  (t) => [
    uniqueIndex('ux_statuses_client').on(t.userId, t.clientId),
    index('ix_statuses_user_live').on(t.userId, t.expiresAt),
    index('ix_statuses_media').on(t.mediaId).where(sql`${t.mediaId} IS NOT NULL`),
    index('ix_statuses_expiry').on(t.expiresAt),
    check('ck_statuses_kind', sql.raw(enumCheck('kind', STATUS_KIND))),
    check('ck_statuses_background', sql.raw(enumCheck('background', STATUS_BACKGROUND))),
    check('ck_statuses_font', sql.raw(enumCheck('font', STATUS_FONT))),
    check(
      'ck_statuses_shape',
      sql`(${t.kind} = 'text' AND ${t.text} IS NOT NULL AND ${t.mediaId} IS NULL AND ${t.caption} IS NULL)
       OR (${t.kind} IN ('photo', 'video') AND ${t.text} IS NULL AND ${t.background} IS NULL AND ${t.font} IS NULL)`,
    ),
    check('ck_statuses_expiry', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
).enableRLS();

/** Who may see an update: the author's audience when it was posted. */
export const statusAudience = pgTable(
  'status_audience',
  {
    statusId: uuidRef('status_id')
      .notNull()
      .references(() => statuses.id, { onDelete: 'cascade' }),
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [
    // The feed reads "statuses for me": user first.
    primaryKey({ name: 'pk_status_audience', columns: [t.userId, t.statusId] }),
    index('ix_status_audience_status').on(t.statusId),
  ],
).enableRLS();

/** My Status privacy (D-20 default: my contacts). No row = contacts. */
export const statusPrivacy = pgTable(
  'status_privacy',
  {
    userId: uuidRef('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    mode: enumColumn('mode', STATUS_PRIVACY_MODE).notNull().default('contacts'),
    updatedAt: utcTimestamp('updated_at').notNull().default(sql`now()`),
  },
  () => [check('ck_status_privacy_mode', sql.raw(enumCheck('mode', STATUS_PRIVACY_MODE)))],
).enableRLS();

/** The people of "except…" or "only share with…" (whichever mode is on). */
export const statusPrivacyList = pgTable(
  'status_privacy_list',
  {
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    memberId: uuidRef('member_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ name: 'pk_status_privacy_list', columns: [t.userId, t.memberId] })],
).enableRLS();

/** People whose updates I moved to "Muted". */
export const statusMutes = pgTable(
  'status_mutes',
  {
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mutedUserId: uuidRef('muted_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'pk_status_mutes', columns: [t.userId, t.mutedUserId] }),
    check('ck_status_mutes_not_self', sql`${t.userId} <> ${t.mutedUserId}`),
  ],
).enableRLS();

// ─── Calls (Backend-48, D-23) ───────────────────────────────────────────────

/**
 * A voice or video call in a chat. Audio and video never pass through the
 * API: the phones talk to LiveKit in `room_name`; this row is who may join
 * and how it ended. Written only by the SECURITY DEFINER functions in 0046.
 */
export const calls = pgTable(
  'calls',
  {
    id: uuidPk(),
    conversationId: uuidRef('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    type: enumColumn('type', CALL_TYPE).notNull(),
    startedBy: uuidRef('started_by').references(() => users.id, { onDelete: 'set null' }),
    status: enumColumn('status', CALL_STATUS).notNull().default('ringing'),
    endReason: enumColumn('end_reason', CALL_END_REASON),
    /** The LiveKit room: `call_<id>`, one per call. */
    roomName: varchar('room_name', { length: 64 }).notNull(),
    createdAt: createdAt(),
    /** When the first person other than the caller joined. */
    answeredAt: utcTimestamp('answered_at'),
    endedAt: utcTimestamp('ended_at'),
  },
  (t) => [
    uniqueIndex('ux_calls_room').on(t.roomName),
    index('ix_calls_conversation').on(t.conversationId, t.createdAt),
    index('ix_calls_live').on(t.conversationId).where(sql`${t.status} <> 'ended'`),
    check('ck_calls_type', sql.raw(enumCheck('type', CALL_TYPE))),
    check('ck_calls_status', sql.raw(enumCheck('status', CALL_STATUS))),
    check('ck_calls_end_reason', sql.raw(enumCheck('end_reason', CALL_END_REASON))),
    check(
      'ck_calls_ended',
      sql`(${t.status} = 'ended') = (${t.endedAt} IS NOT NULL AND ${t.endReason} IS NOT NULL)`,
    ),
  ],
).enableRLS();

/** Everyone a call rang, and what each of them did. */
export const callParticipants = pgTable(
  'call_participants',
  {
    callId: uuidRef('call_id')
      .notNull()
      .references(() => calls.id, { onDelete: 'cascade' }),
    userId: uuidRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    state: enumColumn('state', CALL_PARTICIPANT_STATE).notNull().default('ringing'),
    /** The first time they joined (kept across a rejoin). */
    joinedAt: utcTimestamp('joined_at'),
    leftAt: utcTimestamp('left_at'),
  },
  (t) => [
    primaryKey({ name: 'pk_call_participants', columns: [t.callId, t.userId] }),
    // "Is this person busy?" and "my call history".
    index('ix_call_participants_user').on(t.userId, t.state),
    check('ck_call_participants_state', sql.raw(enumCheck('state', CALL_PARTICIPANT_STATE))),
  ],
).enableRLS();
