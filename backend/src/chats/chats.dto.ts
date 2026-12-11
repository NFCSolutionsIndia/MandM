import { z } from 'zod';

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

/** `until`: an ISO date-time, `"always"`, or `null` to unmute. */
export const muteSchema = z.object({
  until: z.union([z.string().datetime({ offset: true }), z.literal('always'), z.null()]),
});

export const listMessagesSchema = z
  .object({
    before: uuid.optional(),
    after: uuid.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((q) => !(q.before && q.after), {
    message: 'give before or after, not both',
    path: ['before'],
  });

export const SEND_KINDS = ['text', 'photo', 'video', 'voice'] as const;

export const sendMessageSchema = z
  .object({
    clientId: uuid,
    kind: z.enum(SEND_KINDS),
    body: z.string().max(4000).optional(),
    mediaId: uuid.optional(),
    replyToId: uuid.optional(),
  })
  .superRefine((b, ctx) => {
    if (b.kind === 'text') {
      if (!b.body || b.body.trim() === '') {
        ctx.addIssue({ code: 'custom', path: ['body'], message: 'a text message needs a body' });
      }
      if (b.mediaId) {
        ctx.addIssue({ code: 'custom', path: ['mediaId'], message: 'a text message has no media' });
      }
    } else {
      if (!b.mediaId) {
        ctx.addIssue({ code: 'custom', path: ['mediaId'], message: `a ${b.kind} message needs mediaId` });
      }
      if (b.kind === 'voice' && b.body) {
        ctx.addIssue({ code: 'custom', path: ['body'], message: 'a voice message has no caption' });
      }
    }
  });

export const pointerSchema = z.object({ upToMessageId: uuid });

export const deleteMessageSchema = z.object({
  for: z.enum(['me', 'everyone']).default('me'),
});

export const contactsSchema = z.object({
  q: z.string().trim().min(1).max(254).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ListChatsDto = z.infer<typeof listChatsSchema>;
export type OpenDirectDto = z.infer<typeof openDirectSchema>;
export type CreateGroupDto = z.infer<typeof createGroupSchema>;
export type UpdateGroupDto = z.infer<typeof updateGroupSchema>;
export type AddMembersDto = z.infer<typeof addMembersSchema>;
export type MuteDto = z.infer<typeof muteSchema>;
export type ListMessagesDto = z.infer<typeof listMessagesSchema>;
export type SendMessageDto = z.infer<typeof sendMessageSchema>;
export type PointerDto = z.infer<typeof pointerSchema>;
export type DeleteMessageDto = z.infer<typeof deleteMessageSchema>;
export type ContactsDto = z.infer<typeof contactsSchema>;
