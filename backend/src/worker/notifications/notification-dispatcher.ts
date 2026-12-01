import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DbService } from '../../db/db.service.js';
import { MailService } from '../../mail/mail.service.js';

/** A failed notification email is tried again this much later, at most this many times. */
const EMAIL_RETRY_MINUTES = 30;
const EMAIL_MAX_TRIES = 3;

/**
 * Sends the outbound side of a notification, and records it in `channels_sent`.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  Email only, for now. Push is PHASE-07 (APNs/FCM).
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `pending_channels` holds what is still to go out; `send_after` holds when
 * (quiet hours already applied by NotificationWriter). This takes the email
 * rung, the same way the delivery engine takes a capsule:
 *
 *   1. CLAIM    remove 'email' from pending, in a short transaction with
 *               SKIP LOCKED, so two workers never send the same one
 *   2. SEND     outside any transaction
 *   3. RECORD   `channels_sent.email` = when, or put it back with a delay
 *
 * The in-app row never waits for this. A row whose only pending channel is
 * push stays as it is until PHASE-07 has something to send it with.
 */
@Injectable()
export class NotificationDispatcher {
  private readonly logger = new Logger(NotificationDispatcher.name);

  constructor(
    private readonly db: DbService,
    private readonly mail: MailService,
  ) {}

  /** Returns how many emails went out. */
  async sweep(batch = 25): Promise<number> {
    const claimed = await this.db.workerTx((tx) =>
      tx.execute<{ id: string; email: string | null; payload: Record<string, unknown> | null; tries: number }>(sql`
        UPDATE notifications n
           SET pending_channels = array_remove(n.pending_channels, 'email')
          FROM users u
         WHERE u.id = n.user_id
           AND n.id IN (
             SELECT id FROM notifications
              WHERE 'email' = ANY(pending_channels)
                AND send_after <= now()
              ORDER BY send_after
              LIMIT ${batch}
              FOR UPDATE SKIP LOCKED)
        RETURNING n.id, u.email, n.payload,
                  COALESCE((n.channels_sent ->> 'emailTries')::int, 0) AS tries
      `),
    );

    let sent = 0;
    for (const n of claimed.rows) {
      const title = typeof n.payload?.title === 'string' ? n.payload.title : null;
      const body = typeof n.payload?.body === 'string' ? n.payload.body : '';

      if (!n.email || !title) {
        await this.record(n.id, { emailSkipped: n.email ? 'no title' : 'no address' });
        continue;
      }

      try {
        await this.mail.sendNotification(n.email, title, body);
        await this.record(n.id, { email: new Date().toISOString() });
        sent++;
      } catch (error) {
        const tries = Number(n.tries) + 1;
        const message = (error as Error).message;
        this.logger.warn(`Notification email ${n.id} failed (try ${tries}): ${message}`);

        if (tries >= EMAIL_MAX_TRIES) {
          await this.record(n.id, { emailFailed: message.slice(0, 200), emailTries: tries });
        } else {
          await this.db.workerTx((tx) =>
            tx.execute(sql`
              UPDATE notifications
                 SET pending_channels = array_append(array_remove(pending_channels, 'email'), 'email'),
                     send_after = now() + make_interval(mins => ${EMAIL_RETRY_MINUTES}),
                     channels_sent = COALESCE(channels_sent, '{}'::jsonb) || ${JSON.stringify({ emailTries: tries })}::jsonb
               WHERE id = ${n.id}
            `),
          );
        }
      }
    }

    return sent;
  }

  private async record(id: string, entry: Record<string, unknown>): Promise<void> {
    await this.db.workerTx((tx) =>
      tx.execute(sql`
        UPDATE notifications
           SET channels_sent = COALESCE(channels_sent, '{}'::jsonb) || ${JSON.stringify(entry)}::jsonb
         WHERE id = ${id}
      `),
    );
  }
}
