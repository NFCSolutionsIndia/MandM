import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { LiveKitService } from '../calls/livekit.service.js';
import { ChatEvents } from '../chats/chat-events.js';
import { DbService } from '../db/db.service.js';
import type { ClaimedJob } from './job-queue.service.js';

type AudienceRow = { chat_id: string; status: string; end_reason: string | null; user_ids: string[] | null };

/**
 * The `call_timeout` job (Backend-48), queued by `app_call_start()` 45 s
 * ahead. A call nobody answered ends as missed, with its chat line ("Missed
 * video call"), and its LiveKit room is closed so the caller's phone stops.
 * A group call someone answered goes on; those still ringing missed it.
 * A call that already ended is left alone, so a late or repeated job is harmless.
 *
 * Backend-49: everyone in the call hears it over the WebSocket (call.ended,
 * or call.participant `missed` for a group call that goes on), and the
 * missed-call push is queued by the function itself.
 */
@Injectable()
export class CallTimeoutHandler {
  private readonly logger = new Logger(CallTimeoutHandler.name);

  constructor(
    private readonly db: DbService,
    private readonly livekit: LiveKitService,
    private readonly events: ChatEvents,
  ) {}

  async handle(job: ClaimedJob): Promise<void> {
    const callId = job.payload.callId;
    if (typeof callId !== 'string') {
      this.logger.warn(`call_timeout job ${job.id} has no callId`);
      return;
    }
    const { row, audience } = await this.db.workerTx(async (tx) => {
      const r = await tx.execute<{ ended: boolean; room_name: string | null; missed: string[] | null }>(sql`
        SELECT * FROM app_call_timeout(${callId}::uuid)
      `);
      const a = await tx.execute<AudienceRow>(sql`SELECT * FROM app_call_audience(${callId}::uuid)`);
      return { row: r.rows[0], audience: a.rows[0] };
    });
    const userIds = audience?.user_ids ?? [];

    if (row?.ended) {
      this.logger.log(`call ${callId} missed: nobody answered in 45 s`);
      if (audience && userIds.length) {
        this.events.publish({ type: 'call.ended', userIds, callId, chatId: audience.chat_id, endReason: audience.end_reason });
        this.events.publish({ type: 'chat.updated', userIds, chatId: audience.chat_id });
      }
      if (row.room_name) await this.livekit.closeRoom(row.room_name);
      return;
    }
    if (audience && userIds.length) {
      for (const userId of row?.missed ?? []) {
        this.events.publish({ type: 'call.participant', userIds, callId, chatId: audience.chat_id, userId, state: 'missed' });
      }
    }
  }
}
