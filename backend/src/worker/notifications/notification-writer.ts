import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { Tx } from '../../db/db.service.js';
import {
  NON_SUPPRESSIBLE_NOTIFICATIONS,
  type NotificationChannel,
  type NotificationType,
} from '../../shared/enums.js';

/**
 * One notification, as a producer asks for it.
 *
 * `payload` follows the BE-12 contract: `{ title, body, memberId?, actorName?,
 * ...extras }`. The API fills in a default title per type when one is missing,
 * but every producer here writes its own.
 */
export interface NotificationDraft {
  userId: string;
  type: NotificationType;
  payload: {
    title: string;
    body: string;
    memberId?: string | null;
    actorName?: string | null;
    [key: string]: unknown;
  };
  deepLink: string | null;
  /** What makes this notification unique for this user. See `notifications.dedupe_key`. */
  dedupeKey: string;
  /** Outbound channels the producer would like. The user's switches narrow it. */
  channels: readonly NotificationChannel[];
}

/**
 * Writes notification rows for the worker (BE-15).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  One statement decides everything, so nothing can disagree with it.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   in-app row      always written: the centre is the record of what was said
 *   push / email    the producer's request, minus what the user switched off
 *                   for this type (notification_preferences)
 *   when            now, or the end of the user's quiet hours in their own
 *                   zone, for every type the user may switch off (D-14)
 *   once            ON CONFLICT on (user_id, dedupe_key) — a sweep that runs
 *                   every few minutes, or a delivery retried after a crash,
 *                   says each thing a single time
 *
 * A non-suppressible type (capsule_failed, security, billing) ignores quiet
 * hours, and the database already refuses to let its channels be switched off.
 *
 * Runs inside the caller's transaction, so a notification and the event it is
 * about (a delivery recorded, a reply marked) commit or roll back together.
 */
@Injectable()
export class NotificationWriter {
  /** The new row's id, or null when it already existed or the user is gone. */
  async write(tx: Tx, draft: NotificationDraft): Promise<string | null> {
    const suppressible = !(NON_SUPPRESSIBLE_NOTIFICATIONS as readonly string[]).includes(draft.type);
    const channels = `{${draft.channels.join(',')}}`;

    const payload = Object.fromEntries(
      Object.entries(draft.payload).filter(([, v]) => v !== null && v !== undefined),
    );

    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO notifications
        (id, user_id, type, payload, deep_link, dedupe_key, pending_channels, send_after)
      SELECT uuid_generate_v7(), u.id, ${draft.type}, ${JSON.stringify(payload)}::jsonb,
             ${draft.deepLink}, ${draft.dedupeKey},
             ARRAY(
               SELECT ch FROM unnest(${channels}::text[]) AS ch
                WHERE (ch = 'push'  AND COALESCE(p.push_enabled, true))
                   OR (ch = 'email' AND COALESCE(p.email_enabled, true))
             ),
             CASE WHEN ${suppressible}
                  THEN app_quiet_until(u.timezone, p.quiet_hours_start, p.quiet_hours_end, now())
                  ELSE now()
             END
        FROM users u
        LEFT JOIN notification_preferences p ON p.user_id = u.id AND p.type = ${draft.type}
       WHERE u.id = ${draft.userId}
         AND u.deleted_at IS NULL
      ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
      RETURNING id
    `);

    return result.rows[0]?.id ?? null;
  }
}
