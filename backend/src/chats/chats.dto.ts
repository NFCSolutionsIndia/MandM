import { z } from 'zod';

import { CHAT_ROLE, REPORT_REASON } from '../shared/enums.js';

/** D-18 default: how long after sending a message may be deleted for everyone. */
export const DELETE_FOR_EVERYONE_WINDOW = '1 hour';

/** Rate limit (Backend-36): at most this many messages per sender per window. */
export const SEND_LIMIT = { messages: 30, seconds: 10 } as const;

const uuid = z.string().uuid();

export const listChatsSchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/** Start (or reopen) a direct chat: by user id, or by a verified email or phone. */
export const openDirectSchema = z
  .object({
    userId: uuid.optional(),
    email: z.string().trim().email().max(254).optional(),
    phone: z
      .string()
      .trim()
      .regex(/^\+[1-9]\d{6,14}$/, 'must be E.164, e.g. +919876543210')
      .optional(),
  })
  .refine((b) => [b.userId, b.email, b.phone].filter(Boolean).length === 1, {
    message: 'give exactly one of userId, email or phone',
    path: ['userId'],
  });

export const createGroupSchema = z.object({
  title: z.string().trim().min(1).max(100),
  memberIds: z.array(uuid).min(1).max(49),
  avatarMediaId: uuid.optional(),
});

export const updateGroupSchema = z
  .object({
    title: z.string().trim().min(1).max(100).optional(),
    avatarMediaId: uuid.nullable().optional(),
  })
  .refine((b) => b.title !== undefined || b.avatarMediaId !== undefined, {
    message: 'nothing to change',
    path: ['title'],
  });

export const addMembersSchema = z.object({
  userIds: z.array(uuid).min(1).max(49),
});

/** Backend-47: `PATCH /chats/{id}/members/{userId}`, make or dismiss a group admin. */
export const setRoleSchema = z.object({
  role: z.enum(CHAT_ROLE),
});

/** `until`: an ISO date-time, `"always"`, or `null` to unmute. */
export const muteSchema = z.object({
  until: z.union([z.string().datetime({ offset: true }), z.literal('always'), z.null()]),
});

export const listMessagesSchema = z
  .object({
    before: uuid.optional(),
    after: uuid.optional(),
    /** Backend-41: the page with this message in the middle ("jump to"). */
    around: uuid.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((q) => [q.before, q.after, q.around].filter(Boolean).length <= 1, {
    message: 'give at most one of before, after or around',
    path: ['before'],
  });

export const SEND_KINDS = [
  'text', 'photo', 'video', 'voice',
  // Backend-43
  'document', 'audio', 'contact', 'location', 'memory',
] as const;

/** The kinds that carry an uploaded file (`mediaId`). */
export const FILE_KINDS: readonly string[] = ['photo', 'video', 'voice', 'document', 'audio'];

/** E.164: "+919876543210". */
const E164 = /^\+[1-9]\d{6,14}$/;

/**
 * A contact card (Backend-43): a MandM user, filled in by the server, or a
 * phone-book contact stored as given.
 */
export const contactCardSchema = z.union([
  z.object({ userId: uuid }).strict(),
  z
    .object({
      name: z.string().trim().min(1).max(100),
      phones: z.array(z.string().trim().regex(E164, 'must be in E.164 form, like +919876543210')).max(5).default([]),
      emails: z.array(z.string().trim().toLowerCase().pipe(z.email())).max(5).default([]),
    })
    .strict()
    .refine((c) => c.phones.length + c.emails.length > 0, {
      message: 'give at least one phone or email',
      path: ['phones'],
    }),
]);

/** A place (Backend-43). The app draws the map; the server keeps the point. */
export const locationSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    name: z.string().trim().max(100).optional(),
    address: z.string().trim().max(200).optional(),
  })
  .strict();

/** Which extra fields each kind takes; anything else is refused. */
const TAKES: Record<(typeof SEND_KINDS)[number], { body: 'required' | 'optional' | 'none'; field?: string }> = {
  text: { body: 'required' },
  photo: { body: 'optional', field: 'mediaId' },
  video: { body: 'optional', field: 'mediaId' },
  voice: { body: 'none', field: 'mediaId' },
  document: { body: 'optional', field: 'mediaId' },
  audio: { body: 'optional', field: 'mediaId' },
  contact: { body: 'none', field: 'contact' },
  location: { body: 'none', field: 'location' },
  memory: { body: 'optional', field: 'memoryId' },
};

export const sendMessageSchema = z
  .object({
    clientId: uuid,
    kind: z.enum(SEND_KINDS),
    body: z.string().max(4000).optional(),
    mediaId: uuid.optional(),
    replyToId: uuid.optional(),
    /** Backend-44, reply privately: the chat (a group) the quoted message is in. */
    replyToChatId: uuid.optional(),
    contact: contactCardSchema.optional(),
    location: locationSchema.optional(),
    memoryId: uuid.optional(),
  })
  .superRefine((b, ctx) => {
    if (b.replyToChatId && !b.replyToId) {
      ctx.addIssue({ code: 'custom', path: ['replyToChatId'], message: 'needs replyToId' });
    }
    const rule = TAKES[b.kind];
    const hasBody = Boolean(b.body && b.body.trim() !== '');
    if (rule.body === 'required' && !hasBody) {
      ctx.addIssue({ code: 'custom', path: ['body'], message: `a ${b.kind} message needs a body` });
    }
    if (rule.body === 'none' && b.body) {
      ctx.addIssue({ code: 'custom', path: ['body'], message: `a ${b.kind} message has no caption` });
    }
    for (const field of ['mediaId', 'contact', 'location', 'memoryId'] as const) {
      const wanted = rule.field === field;
      if (wanted && b[field] === undefined) {
        ctx.addIssue({ code: 'custom', path: [field], message: `a ${b.kind} message needs ${field}` });
      }
      if (!wanted && b[field] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [field], message: `a ${b.kind} message has no ${field}` });
      }
    }
  });

export const pointerSchema = z.object({ upToMessageId: uuid });

export const deleteMessageSchema = z.object({
  for: z.enum(['me', 'everyone']).default('me'),
});

/** `POST /messages/delete` (Backend-44): 1 to 100 messages, for me or for everyone. */
export const deleteManySchema = z
  .object({
    ids: z.array(uuid).min(1).max(100, 'at most 100 messages at once'),
    for: z.enum(['me', 'everyone']),
  })
  .strict();

/** `DELETE /chats/{id}?for=me` (Backend-44): only "for me" exists. */
export const deleteChatSchema = z.object({ for: z.literal('me').default('me') });

export const contactsSchema = z.object({
  q: z.string().trim().min(1).max(254).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ListChatsDto = z.infer<typeof listChatsSchema>;
export type OpenDirectDto = z.infer<typeof openDirectSchema>;
export type CreateGroupDto = z.infer<typeof createGroupSchema>;
export type UpdateGroupDto = z.infer<typeof updateGroupSchema>;
export type AddMembersDto = z.infer<typeof addMembersSchema>;
export type SetRoleDto = z.infer<typeof setRoleSchema>;
export type MuteDto = z.infer<typeof muteSchema>;
export type ListMessagesDto = z.infer<typeof listMessagesSchema>;
export type SendMessageDto = z.infer<typeof sendMessageSchema>;
export type PointerDto = z.infer<typeof pointerSchema>;
export type DeleteMessageDto = z.infer<typeof deleteMessageSchema>;
export type ContactsDto = z.infer<typeof contactsSchema>;
export type DeleteManyDto = z.infer<typeof deleteManySchema>;

// ─── Backend-41: contact info, media/links/docs, search inside a chat ──────

export const CHAT_MEDIA_TYPES = ['media', 'links', 'docs'] as const;

/** `GET /chats/{id}/media?type=&cursor=&limit=`: cursor is the last messageId of the page. */
export const chatMediaSchema = z.object({
  type: z.enum(CHAT_MEDIA_TYPES).default('media'),
  cursor: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** `GET /chats/{id}/messages/search?q=&cursor=&limit=`. */
export const chatSearchSchema = z.object({
  q: z.string().trim().min(2, 'type at least 2 characters').max(100),
  cursor: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

export type ChatMediaDto = z.infer<typeof chatMediaSchema>;
export type ChatSearchDto = z.infer<typeof chatSearchSchema>;

// ─── Backend-39: username search and chat requests ──────────────────────────

/** Searches per user per minute (anti-scraping, Backend-39). */
export const SEARCH_LIMIT = { requests: 60, seconds: 60 } as const;

/** `?q=` at least 2 characters; a leading `@` is ignored. */
export const userSearchSchema = z.object({
  q: z
    .string()
    .trim()
    .transform((q) => q.replace(/^@+/, '').toLowerCase())
    .pipe(z.string().min(2, 'type at least 2 characters').max(30)),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(200).optional(),
});

export const createChatRequestSchema = z.object({ userId: uuid });

export const CHAT_REQUEST_BOXES = ['incoming', 'sent'] as const;

export const listChatRequestsSchema = z.object({
  box: z.enum(CHAT_REQUEST_BOXES).default('incoming'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(500).optional(),
});

export type UserSearchDto = z.infer<typeof userSearchSchema>;
export type CreateChatRequestDto = z.infer<typeof createChatRequestSchema>;
export type ListChatRequestsDto = z.infer<typeof listChatRequestsSchema>;

// ─── Backend-42: block and report ───────────────────────────────────────────

/** `GET /users/me/blocked?cursor=&limit=`. */
export const blockedListSchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** `POST /users/{id}/report { reason, note?, block? }`. */
export const reportUserSchema = z
  .object({
    reason: z.enum(REPORT_REASON),
    note: z.string().trim().max(500).optional(),
    block: z.boolean().default(false),
  })
  .strict();

export type BlockedListDto = z.infer<typeof blockedListSchema>;
export type ReportUserDto = z.infer<typeof reportUserSchema>;

// ─── Backend-54: edit, reactions, stars ─────────────────────────────────────

/** How long after sending my message I may edit it (Backend-54). */
export const EDIT_WINDOW = '15 minutes';

/** `PATCH /messages/{id} { body }`: the same rules as sending a text. */
export const editMessageSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * One emoji grapheme: "👍", "❤️", "👍🏽", "👨‍👩‍👧", "🇮🇳", "1️⃣". Every code point
 * must be emoji (pictographs, skin tones, ZWJ, variation selectors, flags,
 * keycaps, tags), and at least one must be a pictograph, flag or keycap, so a
 * bare "1" or "#" is refused.
 */
export function isOneEmoji(value: string): boolean {
  if (value.length < 1 || value.length > 16) return false;
  if ([...GRAPHEMES.segment(value)].length !== 1) return false;
  if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Component})+$/u.test(value)) return false;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value);
}

/** `PUT /messages/{id}/reaction { emoji }`. */
export const reactionSchema = z.object({
  emoji: z.string().refine(isOneEmoji, 'must be one emoji'),
});

/** `GET /messages/starred` and `GET /chats/{id}/messages/starred`. */
export const starredSchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export type EditMessageDto = z.infer<typeof editMessageSchema>;
export type ReactionDto = z.infer<typeof reactionSchema>;
export type StarredDto = z.infer<typeof starredSchema>;
