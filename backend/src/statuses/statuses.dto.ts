import { z } from 'zod';

import { STATUS_BACKGROUND, STATUS_FONT, STATUS_KIND, STATUS_PRIVACY_MODE } from '../shared/enums.js';

const uuid = z.string().uuid();

/** A Status lives this long (Backend-45). */
export const STATUS_TTL_HOURS = 24;

/** At most this many updates per author per 24 hours. */
export const STATUS_POST_LIMIT = 30;

/** Characters, not bytes or UTF-16 units: an emoji counts as one. */
export const STATUS_TEXT_MAX = 700;
const chars = (s: string) => Array.from(s).length;

/**
 * `POST /statuses` (Backend-45). A text update has `text` (1..700) and may
 * pick a background (12) and font (5); a photo or video has `mediaId` (a
 * `POST /uploads { purpose: "status" }` file) and an optional caption.
 * Anything that does not fit is 422.
 */
export const postStatusSchema = z
  .object({
    clientId: uuid,
    kind: z.enum(STATUS_KIND),
    mediaId: uuid.optional(),
    text: z.string().optional(),
    background: z.enum(STATUS_BACKGROUND).optional(),
    font: z.enum(STATUS_FONT).optional(),
    caption: z.string().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (b.kind === 'text') {
      const text = b.text?.trim() ?? '';
      if (!text) issue('text', 'a text Status needs text');
      else if (chars(text) > STATUS_TEXT_MAX) issue('text', `may be at most ${STATUS_TEXT_MAX} characters`);
      if (b.mediaId) issue('mediaId', 'a text Status has no media');
      if (b.caption !== undefined) issue('caption', 'a text Status has no caption');
    } else {
      if (!b.mediaId) issue('mediaId', `a ${b.kind} Status needs mediaId`);
      if (b.text !== undefined) issue('text', `a ${b.kind} Status has a caption, not text`);
      if (b.background) issue('background', 'is for text Status only');
      if (b.font) issue('font', 'is for text Status only');
      if (b.caption && chars(b.caption.trim()) > STATUS_TEXT_MAX) {
        issue('caption', `may be at most ${STATUS_TEXT_MAX} characters`);
      }
    }
  });

/** `PUT /statuses/privacy`: my contacts, all but `userIds`, or only `userIds` (at most 500). */
export const statusPrivacySchema = z
  .object({
    mode: z.enum(STATUS_PRIVACY_MODE),
    userIds: z.array(uuid).max(500, 'at most 500 people').default([]),
  })
  .strict();

export type PostStatusDto = z.infer<typeof postStatusSchema>;
export type StatusPrivacyDto = z.infer<typeof statusPrivacySchema>;
