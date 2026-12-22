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

const CHAT_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif'] as const;

/**
 * A photo, video, audio file or document sent in a chat (Backend-38,
 * Backend-43). Limits per kind. `audio` is a voice note or an audio file; a
 * voice note is also held to 20 MB and 15 minutes when it is SENT as one
 * (`voiceMaxBytes`, `voiceMaxMs`), since the upload cannot tell the two apart.
 * A document may be any listed office/text/zip type or a photo "as file" (D-21).
 */
export const CHAT_UPLOAD = {
  image: {
    mimes: CHAT_IMAGE_MIMES,
    maxBytes: 16 * 1024 * 1024,
    label: 'a photo may not exceed 16 MB',
  },
  video: {
    mimes: ['video/mp4', 'video/quicktime', 'video/3gpp', 'video/webm'],
    maxBytes: 100 * 1024 * 1024,
    label: 'a video may not exceed 100 MB',
  },
  audio: {
    mimes: [
      'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/mp3',
      'audio/ogg', 'audio/opus', 'audio/webm', 'audio/amr',
      'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/flac', 'audio/x-flac',
    ],
    maxBytes: 100 * 1024 * 1024,
    label: 'an audio file may not exceed 100 MB',
  },
  document: {
    mimes: [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'text/plain', 'text/csv', 'application/csv',
      'application/rtf', 'text/rtf',
      'application/vnd.oasis.opendocument.text',
      'application/vnd.oasis.opendocument.spreadsheet',
      'application/vnd.oasis.opendocument.presentation',
      'application/zip', 'application/x-zip-compressed',
      ...CHAT_IMAGE_MIMES,
    ],
    maxBytes: 100 * 1024 * 1024,
    label: 'a document may not exceed 100 MB',
  },
  voiceMaxBytes: 20 * 1024 * 1024,
  voiceMaxMs: 15 * 60 * 1000,
} as const;

/**
 * A Status photo or video (Backend-45): a photo up to 16 MB, a video up to
 * 64 MB and 30 seconds (the app trims; checked on complete from durationMs).
 */
export const STATUS_UPLOAD = {
  image: { mimes: CHAT_IMAGE_MIMES, maxBytes: 16 * 1024 * 1024, label: 'a Status photo may not exceed 16 MB' },
  video: {
    mimes: ['video/mp4', 'video/quicktime', 'video/3gpp', 'video/webm'],
    maxBytes: 64 * 1024 * 1024,
    label: 'a Status video may not exceed 64 MB',
  },
  videoMaxMs: 30_000,
} as const;

export function statusMimeAllowed(kind: string, contentType: string): boolean {
  const rule = kind === 'image' || kind === 'video' ? STATUS_UPLOAD[kind] : null;
  if (!rule) return false;
  const base = contentType.split(';')[0].trim().toLowerCase();
  return (rule.mimes as readonly string[]).includes(base);
}

/** Programs and scripts are never sent in a chat (Backend-43), whatever type the app claims. */
const EXECUTABLE_EXTENSIONS = new Set([
  'apk', 'aab', 'xapk', 'exe', 'msi', 'msix', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl',
  'sh', 'bash', 'zsh', 'csh', 'ksh', 'ps1', 'psm1', 'vbs', 'vbe', 'wsf', 'wsh', 'hta',
  'js', 'mjs', 'cjs', 'jse', 'jar', 'dll', 'so', 'dylib', 'bin', 'run', 'elf',
  'app', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'ipa', 'lnk', 'reg', 'py', 'pl', 'rb',
]);

const EXECUTABLE_MIMES = new Set([
  'application/vnd.android.package-archive', 'application/x-msdownload', 'application/x-msdos-program',
  'application/x-ms-installer', 'application/x-msi', 'application/x-executable', 'application/x-elf',
  'application/x-sh', 'application/x-shellscript', 'text/x-shellscript', 'application/x-bat',
  'application/javascript', 'text/javascript', 'application/x-javascript', 'application/java-archive',
  'application/x-apple-diskimage', 'application/x-debian-package', 'application/x-rpm',
  'application/x-mach-binary', 'application/vnd.microsoft.portable-executable',
]);

/** True for "setup.exe", "app.apk", "run.sh" … or an executable content type. */
export function isExecutableUpload(filename: unknown, contentType: unknown): boolean {
  const name = typeof filename === 'string' ? filename.trim().toLowerCase() : '';
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  const mime = typeof contentType === 'string' ? contentType.split(';')[0].trim().toLowerCase() : '';
  return EXECUTABLE_EXTENSIONS.has(ext) || EXECUTABLE_MIMES.has(mime);
}

/**
 * An end-to-end encrypted chat file (Backend-53, D-24): AES-256-CTR ciphertext
 * whose key and hash travel inside the encrypted message, so the server sees
 * only `application/octet-stream` and the kind. The D-21 sizes per kind still
 * apply (CTR adds no bytes); the type check moves to the phone.
 */
export const CHAT_E2EE_CONTENT_TYPE = 'application/octet-stream';

export function isOctetStream(contentType: unknown): boolean {
  return typeof contentType === 'string' && contentType.split(';')[0].trim().toLowerCase() === CHAT_E2EE_CONTENT_TYPE;
}

/** The D-21 limit an encrypted chat file of this kind is over, or null. */
export function chatE2eeTooBig(kind: unknown, bytes: unknown): string | null {
  const rule = CHAT_UPLOAD[kind as 'image' | 'video' | 'audio' | 'document'];
  const n = Number(bytes);
  if (!rule || !('maxBytes' in rule) || !Number.isFinite(n)) return null;
  return n > rule.maxBytes ? rule.label : null;
}

export function chatMimeAllowed(kind: string, contentType: string): boolean {
  const rule = CHAT_UPLOAD[kind as 'image' | 'video' | 'audio' | 'document'];
  if (!rule || !('mimes' in rule)) return false;
  const base = contentType.split(';')[0].trim().toLowerCase();
  return (rule.mimes as readonly string[]).includes(base);
}

const startUploadFields = z.object({
  /**
   * `memory` (the default, as before BE-33): a file in `memoryId`.
   * `avatar`: a person's photo, in no memory. Image only, at most 10 MB.
   */
  purpose: z.enum(['memory', 'avatar', 'chat', 'chat_e2ee', 'status']).default('memory'),

  /** `chat` and `chat_e2ee` only (Backend-38, Backend-53): the chat the file will be sent in. */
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
  const isChat = v.purpose === 'chat' || v.purpose === 'chat_e2ee';
  if (!isChat && v.chatId) {
    ctx.addIssue({ code: 'custom', path: ['chatId'], message: 'is for chat uploads only' });
  }
  if (!isChat && v.kind === 'document') {
    ctx.addIssue({ code: 'custom', path: ['kind'], message: 'a document can only be sent in a chat' });
  }

  if (v.purpose === 'status') {
    if (v.memoryId) {
      ctx.addIssue({ code: 'custom', path: ['memoryId'], message: 'a Status file belongs to no memory' });
    }
    if (v.vaultId) {
      ctx.addIssue({ code: 'custom', path: ['vaultId'], message: 'is for avatar uploads only' });
    }
    if (v.kind !== 'image' && v.kind !== 'video') {
      ctx.addIssue({ code: 'custom', path: ['kind'], message: 'a Status is a photo (image) or a video' });
      return;
    }
    if (!statusMimeAllowed(v.kind, v.contentType)) {
      ctx.addIssue({ code: 'custom', path: ['contentType'], message: `is not a ${v.kind} type a Status accepts` });
    }
    if (v.bytes > STATUS_UPLOAD[v.kind].maxBytes) {
      ctx.addIssue({ code: 'custom', path: ['bytes'], message: STATUS_UPLOAD[v.kind].label });
    }
    return;
  }

  /**
   * An encrypted chat file (Backend-53): any kind, only octet-stream. The size
   * is checked before this (422, `ChatUploadRulesPipe`), and again here.
   */
  if (v.purpose === 'chat_e2ee') {
    if (!v.chatId) {
      ctx.addIssue({ code: 'custom', path: ['chatId'], message: 'is required for a chat upload' });
    }
    if (v.memoryId) {
      ctx.addIssue({ code: 'custom', path: ['memoryId'], message: 'a chat file belongs to no memory' });
    }
    if (v.vaultId) {
      ctx.addIssue({ code: 'custom', path: ['vaultId'], message: 'is for avatar uploads only' });
    }
    if (!isOctetStream(v.contentType)) {
      ctx.addIssue({ code: 'custom', path: ['contentType'], message: 'an encrypted file is application/octet-stream' });
    }
    const tooBig = chatE2eeTooBig(v.kind, v.bytes);
    if (tooBig) ctx.addIssue({ code: 'custom', path: ['bytes'], message: tooBig });
    return;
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
