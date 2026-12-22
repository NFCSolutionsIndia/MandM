import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { LiveKitService } from '../calls/livekit.service.js';
import { DbService } from '../db/db.service.js';
import type { ClaimedJob } from './job-queue.service.js';

/**
 * The `call_timeout` job (Backend-48), queued by `app_call_start()` 45 s
 * ahead. A call nobody answered ends as missed, with its chat line ("Missed
 * video call"), and its LiveKit room is closed so the caller's phone stops.
 * A group call someone answered goes on; those still ringing missed it.
 * A call that already ended is left alone, so a late or repeated job is harmless.
 */
@Injectable()
export class CallTimeoutHandler {
  private readonly logger = new Logger(CallTimeoutHandler.name);

  constructor(
    private readonly db: DbService,
    private readonly livekit: LiveKitService,
  ) {}

  async handle(job: ClaimedJob): Promise<void> {
    const callId = job.payload.callId;
    if (typeof callId !== 'string') {
      this.logger.warn(`call_timeout job ${job.id} has no callId`);
      return;
    }
    const result = await this.db.workerTx((tx) =>
      tx.execute<{ ended: boolean; room_name: string | null }>(sql`
        SELECT * FROM app_call_timeout(${callId}::uuid)
      `),
    );
    const row = result.rows[0];
    if (row?.ended && row.room_name) {
      this.logger.log(`call ${callId} missed: nobody answered in 45 s`);
      await this.livekit.closeRoom(row.room_name);
    }
  }
}
