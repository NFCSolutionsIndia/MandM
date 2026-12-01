import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DbService } from '../../db/db.service.js';
import { replyCopy } from './notification-copy.js';
import { NotificationWriter } from './notification-writer.js';

/**
 * `capsule_reply`: "Mom replied to your capsule".
 *
 * A reply is written by somebody with no account, through `app_post_reply`
 * (migration 0005), so there is no request handler to raise the notification.
 * The worker sweeps instead: every reply with `notified_at IS NULL`, served by
 * the partial index `ix_replies_unnotified`.
 *
 * Claimed with `FOR UPDATE SKIP LOCKED`, and marked in the same transaction as
 * the notification is written. Two workers never tell a sender twice, and a
 * crash between the two writes is impossible because there is no "between".
 */
@Injectable()
export class CapsuleRepliesProducer {
  private readonly logger = new Logger(CapsuleRepliesProducer.name);

  constructor(
    private readonly db: DbService,
    private readonly writer: NotificationWriter,
  ) {}

  /** Returns how many replies were turned into notifications. */
  async sweep(batch = 50): Promise<number> {
    return this.db.workerTx(async (tx) => {
      const replies = await tx.execute<{
        reply_id: string;
        capsule_id: string;
        recipient_id: string;
        body: string | null;
        has_media: boolean;
        owner_id: string | null;
        capsule_title: string | null;
        recipient_name: string | null;
        member_id: string | null;
      }>(sql`
        SELECT q.id AS reply_id, q.capsule_id, q.recipient_id, q.body,
               (q.media_asset_id IS NOT NULL) AS has_media,
               c.owner_id, c.title AS capsule_title,
               COALESCE(NULLIF(btrim(m.nickname), ''), m.name, r.name) AS recipient_name,
               m.id AS member_id
          FROM capsule_replies q
          LEFT JOIN capsules c ON c.id = q.capsule_id
          LEFT JOIN capsule_recipients r ON r.id = q.recipient_id
          LEFT JOIN members m ON m.id = r.member_id
         WHERE q.notified_at IS NULL
         ORDER BY q.created_at
         LIMIT ${batch}
         FOR UPDATE OF q SKIP LOCKED
      `);

      for (const q of replies.rows) {
        // A capsule the worker cannot see (a draft, which cannot have replies)
        // or whose owner is gone: nobody to tell. Marked anyway, so it does
        // not come back on every sweep.
        if (q.owner_id && q.recipient_name) {
          const copy = replyCopy({
            recipientName: q.recipient_name,
            capsuleTitle: q.capsule_title,
            replyBody: q.body,
            hasMedia: q.has_media,
          });

          await this.writer.write(tx, {
            userId: q.owner_id,
            type: 'capsule_reply',
            payload: {
              ...copy,
              memberId: q.member_id,
              actorName: q.recipient_name,
              capsuleId: q.capsule_id,
              recipientId: q.recipient_id,
              replyId: q.reply_id,
            },
            deepLink: `mm://capsules/${q.capsule_id}`,
            dedupeKey: `capsule_reply:${q.reply_id}`,
            channels: ['push'],
          });
        }

        await tx.execute(sql`
          UPDATE capsule_replies SET notified_at = now() WHERE id = ${q.reply_id}
        `);
      }

      if (replies.rows.length > 0) {
        this.logger.log(`Told senders about ${replies.rows.length} repl${replies.rows.length === 1 ? 'y' : 'ies'}.`);
      }
      return replies.rows.length;
    });
  }
}
