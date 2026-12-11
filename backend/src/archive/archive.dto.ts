import { z } from 'zod';

import { MEDIA_KIND, OCCURRED_PRECISION } from '../shared/enums.js';

/**
 * Request shapes for the archive endpoints.
 *
 * Declared here and nowhere else, so the OpenAPI document and the generated
 * Swift and Kotlin clients cannot drift from what the server accepts.
 */

export const createMemorySchema = z.object({
  title: z.string().trim().max(300).optional(),
  note: z.string().trim().max(20_000).optional(),

  /**
   * When it HAPPENED. Required, and the one field a client cannot shrug at:
   * defaulting it to "now" is how a scanned 1974 photograph ends up filed
   * under the Tuesday somebody digitised it.
   */
  occurredAt: z.coerce.date(),

  occurredPrecision: z.enum(OCCURRED_PRECISION).default('exact'),
  occasion: z.string().trim().max(32).optional(),

  /**
   * The id the DEVICE assigned, which makes a retry idempotent.
   *
   * Required, not optional. An optional idempotency key is one the client
   * will omit, and then an ambiguous failure becomes two copies of the same
   * moment.
   */
  clientId: z.string().uuid(),
});

export const listMemoriesSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),

  /** Keyset pagination: the `occurredAt` of the last row you saw. */
  before: z.coerce.date().optional(),
});

/**
 * A person's photo (BE-33): one still image, small. There is no server-side
 * resizing yet, so the app should send a downscaled picture; the cap stops a
 * 40 MB camera original being signed into every Home screen.
 */
export const AVATAR_UPLOAD = {
  mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
  maxBytes: 10 * 1024 * 1024,
} as const;

export function avatarMimeAllowed(contentType: string): boolean {
  const base = contentType.split(';')[0].trim().toLowerCase();
  return (AVATAR_UPLOAD.mimes as readonly string[]).includes(base);
}

/**
 * A photo, video or voice note sent in a chat (Backend-38). Limits per kind;
 * a voice note may also not be longer than 15 minutes (checked on complete,
 * from the duration the app reports).
 */
export const CHAT_UPLOAD = {
  image: {
    mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif'],
    maxBytes: 16 * 1024 * 1024,
    label: 'a photo may not exceed 16 MB',
  },
  video: {
    mimes: ['video/mp4', 'video/quicktime', 'video/3gpp', 'video/webm'],
    maxBytes: 100 * 1024 * 1024,
    label: 'a video may not exceed 100 MB',
  },
  audio: {
    mimes: ['audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/opus', 'audio/webm', 'audio/amr'],
    maxBytes: 20 * 1024 * 1024,
    label: 'a voice note may not exceed 20 MB',
  },
  voiceMaxMs: 15 * 60 * 1000,
} as const;

export function chatMimeAllowed(kind: string, contentType: string): boolean {
  const rule = CHAT_UPLOAD[kind as 'image' | 'video' | 'audio'];
  if (!rule || !('mimes' in rule)) return false;
  const base = contentType.split(';')[0].trim().toLowerCase();
  return (rule.mimes as readonly string[]).includes(base);
}

const startUploadFields = z.object({
  /**
   * `memory` (the default, as before BE-33): a file in `memoryId`.
   * `avatar`: a person's photo, in no memory. Image only, at most 10 MB.
   */
  purpose: z.enum(['memory', 'avatar', 'chat']).default('memory'),

  /** `chat` only (Backend-38): the chat the file will be sent in. */
  chatId: z.string().uuid().optional(),

  /** Required for `memory`; must be absent for `avatar`. */
  memoryId: z.string().uuid().optional(),

  /**
   * `avatar` only: which vault stores the file. Optional: by default the
   * caller's own vault (personal first, then oldest). It decides storage
   * placement only; the avatar is readable by its uploader alone.
   */
  vaultId: z.string().uuid().optional(),

  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(128),

  /**
   * Declared up front so the quota can be checked BEFORE a byte moves, and so
   * the signed URL can commit the client to it.
   */
  bytes: z.coerce
    .number()
    .int()
    .positive()
    .max(5 * 1024 * 1024 * 1024, 'a single file may not exceed 5 GiB'),

  kind: z.enum(MEDIA_KIND),

  /** The device's own id for this upload, so a retry resumes rather than restarts. */
  clientId: z.string().uuid(),
});

export const startUploadSchema = startUploadFields.superRefine((v, ctx) => {
  if (v.purpose !== 'chat' && v.chatId) {
    ctx.addIssue({ code: 'custom', path: ['chatId'], message: 'is for chat uploads only' });
  }

  if (v.purpose === 'chat') {
    if (!v.chatId) {
      ctx.addIssue({ code: 'custom', path: ['chatId'], message: 'is required for a chat upload' });
    }
    if (v.memoryId) {
      ctx.addIssue({ code: 'custom', path: ['memoryId'], message: 'a chat file belongs to no memory' });
    }
    if (v.vaultId) {
      ctx.addIssue({ code: 'custom', path: ['vaultId'], message: 'is for avatar uploads only' });
    }
    if (!chatMimeAllowed(v.kind, v.contentType)) {
      ctx.addIssue({ code: 'custom', path: ['contentType'], message: `is not a ${v.kind} type a chat accepts` });
    }
    const rule = CHAT_UPLOAD[v.kind];
    if (v.bytes > rule.maxBytes) {
      ctx.addIssue({ code: 'custom', path: ['bytes'], message: rule.label });
    }
    return;
  }

  if (v.purpose === 'memory') {
    if (!v.memoryId) {
      ctx.addIssue({ code: 'custom', path: ['memoryId'], message: 'is required for a memory upload' });
    }
    if (v.vaultId) {
      ctx.addIssue({ code: 'custom', path: ['vaultId'], message: 'is for avatar uploads only' });
    }
    return;
  }

  // purpose: avatar
  if (v.memoryId) {
    ctx.addIssue({ code: 'custom', path: ['memoryId'], message: 'an avatar belongs to no memory' });
  }
  if (v.kind !== 'image') {
    ctx.addIssue({ code: 'custom', path: ['kind'], message: 'an avatar must be an image' });
  }
  if (!avatarMimeAllowed(v.contentType)) {
    ctx.addIssue({
      code: 'custom',
      path: ['contentType'],
      message: 'an avatar must be JPEG, PNG, WebP or HEIC',
    });
  }
  if (v.bytes > AVATAR_UPLOAD.maxBytes) {
    ctx.addIssue({ code: 'custom', path: ['bytes'], message: 'an avatar may not exceed 10 MB' });
  }
});

/**
 * `GET /media?source=&type=&cursor=&limit=` — the Media Hub (Backend-34): every
 * photo and video in memories the caller can read, newest first.
 *
 * `source` (Backend-35): `all` (default) adds what arrived in capsules
 * delivered to the caller; `received` is only that; `sent` is only what the
 * caller sent in capsules that have been delivered.
 */
export const MEDIA_HUB_TYPES = ['all', 'photo', 'video'] as const;
export const MEDIA_HUB_SOURCES = ['all', 'received', 'sent'] as const;

export const mediaHubQuerySchema = z.object({
  source: z.enum(MEDIA_HUB_SOURCES).default('all'),
  type: z.enum(MEDIA_HUB_TYPES).default('all'),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(120).default(60),
});

export const mediaHubSummarySchema = z.object({
  source: z.enum(MEDIA_HUB_SOURCES).default('all'),
});

export type MediaHubQueryDto = z.infer<typeof mediaHubQuerySchema>;
export type MediaHubSummaryDto = z.infer<typeof mediaHubSummarySchema>;

export type CreateMemoryDto = z.infer<typeof createMemorySchema>;
export type ListMemoriesDto = z.infer<typeof listMemoriesSchema>;
export type StartUploadDto = z.infer<typeof startUploadSchema>;
