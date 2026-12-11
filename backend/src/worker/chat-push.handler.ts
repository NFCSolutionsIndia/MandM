import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { previewText, type SystemMeta } from '../chats/chat-text.js';
import { DbService } from '../db/db.service.js';
import type { ClaimedJob } from './job-queue.service.js';
import { PushService, type PushMessage } from './push/push.service.js';

type MessageRow = {
  id: string;
  conversation_id: string;
  kind: string;
  body: string | null;
  meta: SystemMeta | null;
  sender_id: string | null;
  sender_name: string | null;
  deleted_for_everyone: boolean;
  created_at: Date | string;
  chat_kind: 'direct' | 'group';
  chat_title: string | null;
};

type TargetRow = { user_id: string; unread: number };

/**
 * Push for a new chat message (Backend-38), queued by `POST /chats/{id}/messages`.
 *
 * Who gets one: the chat's current members, except the sender, who have not
 * muted it, and whose phone has not already said "delivered" for this message.
 * With Backend-37 an app in the foreground acknowledges a message over its
 * WebSocket within moments, so by the time this runs a member who is looking
 * at the chat has it, and only phones that are away get a notification.
 *
 * What it says: the sender (and the group), and a one-line preview, never an
 * attachment. Notifications of one chat replace each other (`collapseKey`),
 * and the badge is the member's total unread.
 *
 * Never fails the job: a push that cannot be sent is logged and dropped.
 * Retrying a chat notification a day later (the queue's backoff) would be worse
 * than not sending it.
 */
@Injectable()
export class ChatPushHandler {
  private readonly logger = new Logger(ChatPushHandler.name);

  constructor(
    private readonly db: DbService,
    private readonly push: PushService,
  ) {}

  async handle(job: ClaimedJob): Promise<void> {
    const messageId = job.payload.messageId;
    if (typeof messageId !== 'string') {
      this.logger.warn(`chat_push job ${job.id} has no messageId`);
      return;
    }

    const loaded = await this.db.workerTx(async (tx) => {
      const message = (
        await tx.execute<MessageRow>(sql`
          SELECT m.id, m.conversation_id, m.kind, m.body, m.meta, m.sender_id,
                 su.name AS sender_name, m.deleted_for_everyone, m.created_at,
                 c.kind AS chat_kind, c.title AS chat_title
            FROM messages m
            JOIN conversations c ON c.id = m.conversation_id
            LEFT JOIN users su ON su.id = m.sender_id
           WHERE m.id = ${messageId}
        `)
      ).rows[0];
      if (!message || message.deleted_for_everyone) return null;

      const targets = await tx.execute<TargetRow>(sql`
        SELECT cm.user_id,
               (SELECT count(*)::integer
                  FROM conversation_members x
                  JOIN messages mm
                    ON mm.conversation_id = x.conversation_id
                   AND mm.created_at >= x.joined_at
                   AND mm.created_at <= COALESCE(x.left_at, 'infinity'::timestamptz)
                   AND mm.kind <> 'system'
                   AND mm.sender_id IS DISTINCT FROM x.user_id
                   AND (x.last_read_message_id IS NULL OR mm.id > x.last_read_message_id)
                 WHERE x.user_id = cm.user_id) AS unread
          FROM conversation_members cm
         WHERE cm.conversation_id = ${message.conversation_id}
           AND cm.left_at IS NULL
           AND cm.user_id IS DISTINCT FROM ${message.sender_id}::uuid
           AND cm.joined_at <= ${message.created_at}::timestamptz
           AND (cm.muted_until IS NULL OR cm.muted_until <= now())
           AND (cm.last_delivered_message_id IS NULL OR cm.last_delivered_message_id < ${message.id}::uuid)
      `);
      return { message, targets: targets.rows };
    });

    if (!loaded || loaded.targets.length === 0) return;

    const base = chatPushMessage(loaded.message);
    let sent = 0;
    for (const t of loaded.targets) {
      try {
        const s = await this.push.sendToUser(t.user_id, { ...base, badge: Number(t.unread) });
        sent += s.sent;
      } catch (error) {
        this.logger.warn(`chat push to ${t.user_id} failed: ${(error as Error).message}`);
      }
    }
    this.logger.log(`chat push for ${messageId}: ${loaded.targets.length} members, ${sent} sent`);
  }
}

/** Title, preview and link of a chat notification. Exported for tests. */
export function chatPushMessage(m: MessageRow): PushMessage {
  const sender = m.sender_name ?? 'Someone';
  const title = m.chat_kind === 'group' ? `${sender} @ ${m.chat_title ?? 'Group'}` : sender;
  const body = previewText(
    { kind: m.kind, body: m.body, deleted: m.deleted_for_everyone, meta: m.meta },
    (id, subject) => (id && id === m.sender_id ? sender : subject ? 'Someone' : 'someone'),
  );
  return {
    title,
    body,
    link: `mm://chats/${m.conversation_id}`,
    collapseKey: `chat-${m.conversation_id}`,
  };
}
