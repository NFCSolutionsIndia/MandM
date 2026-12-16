import { z } from 'zod';

import { normalizeUsername, usernameProblem } from './username.js';

/** `GET /users/username-available?u=` — any text; a malformed name is an answer, not an error. */
export const usernameAvailableQuerySchema = z.object({
  u: z.string().min(1, 'is required').max(64),
});
export type UsernameAvailableQueryDto = z.infer<typeof usernameAvailableQuerySchema>;

/** `PATCH /users/me/username` — answered with 422 when malformed. */
export const changeUsernameSchema = z.object({
  username: z
    .string()
    .max(64)
    .transform(normalizeUsername)
    .superRefine((u, ctx) => {
      const problem = usernameProblem(u);
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    }),
});
export type ChangeUsernameDto = z.infer<typeof changeUsernameSchema>;

/**
 * An IANA zone: `UTC`, or `Area/Location` such as `Asia/Kolkata`. Never an
 * abbreviation (`IST` means three different zones) or a fixed offset, which
 * would not follow daylight saving. The service also checks PostgreSQL knows it.
 */
const IANA_ZONE = /^(?:UTC|[A-Z][A-Za-z_-]+(?:\/[A-Za-z0-9_+-]+){1,2})$/;

/** BCP 47, as the app sends it: `en`, `en-IN`, `hi-IN`, `zh-Hant-TW`. */
const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;

/** No control characters (newlines, tabs, NUL) in a name shown everywhere. */
// oxlint-disable-next-line no-control-regex -- finding control characters is the point
const CONTROL = /[\u0000-\u001F\u007F]/;

/**
 * `PATCH /users/me` (Backend-40). Send only what changes; at least one field.
 * Email, phone and username are changed elsewhere, so they are refused here
 * rather than silently ignored.
 */
export const updateProfileSchema = z
  .object({
    name: z
      .string()
      .transform((s) => s.trim().replace(/ {2,}/g, ' '))
      .pipe(
        z
          .string()
          .min(1, 'is required')
          .max(200, 'is too long (200 characters at most)')
          .refine((s) => !CONTROL.test(s), 'contains characters that are not allowed'),
      )
      .optional(),
    /** A photo from `POST /uploads` with `purpose: avatar`, or null to remove it. */
    avatarMediaId: z.string().uuid().nullable().optional(),
    timezone: z
      .string()
      .trim()
      .max(64)
      .regex(IANA_ZONE, 'is not an IANA time zone such as Asia/Kolkata')
      .optional(),
    locale: z
      .string()
      .trim()
      .max(16)
      .regex(LOCALE, 'is not a language tag such as en-IN')
      .optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), {
    message: 'Send at least one of name, avatarMediaId, timezone, locale',
  });
export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;
