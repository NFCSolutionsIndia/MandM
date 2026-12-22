import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import type { ClaimedJob } from './job-queue.service.js';
import { PushService, type DataPush, type PushMessage } from './push/push.service.js';

/** How long a ringing push is worth delivering: the ring timeout (Backend-48). */
export const CALL_RING_TTL_SECONDS = 45;

type RingRow = {
  user_id: string;
  chat_id: string;
  chat_kind: 'direct' | 'group';
  chat_title: string | null;
  call_type: 'voice' | 'video';
  caller_id: string | null;
  caller_name: string | null;
  caller_avatar_key: string | null;
};

type MissedRow = {
  user_id: string;
  muted: boolean;
  chat_id: string;
  chat_kind: 'direct' | 'group';
  chat_title: string | null;
  call_type: 'voice' | 'video';
  end_reason: string | null;
  caller_name: string | null;
};

const kindWord = (type: string) => (type === 'video' ? 'video' : 'voice');

/**
 * The ringing push (Backend-49), queued by `app_call_start()` in the same
 * transaction as the call, and NOTIFYed so the worker sends it at once.
 *
 * An FCM data message, priority high, TTL 45 s, no notification block: the
 * app wakes even when it was killed and shows its own full-screen incoming
 * call. Data values are strings, so `caller` is JSON:
 *
 *   { kind: "call", callId, chatId, chatKind, type, caller: "{\"id\",\"name\",\"avatarUrl\"}" }
 *
 * Only the people it still rings when this runs (someone who already
 * answered or declined is not woken), never anyone with a block either way
 * with the caller, never a phone number. Never fails the job: a ring a
 * minute late is worse than none.
 */
@Injectable()
export class CallRingPushHandler {
  private readonly logger = new Logger(CallRingPushHandler.name);

  constructor(
    private readonly db: DbService,
    private readonly push: PushService,
    private readonly storage: StorageService,
  ) {}

  async handle(job: ClaimedJob): Promise<void> {
    const callId = job.payload.callId;
    if (typeof callId !== 'string') {
      this.logger.warn(`call_ring_push job ${job.id} has no callId`);
      return;
    }
    const rows = (
      await this.db.workerTx((tx) =>
        tx.execute<RingRow>(sql`SELECT * FROM app_call_ring_targets(${callId}::uuid)`),
      )
    ).rows;
    if (!rows.length) return;

    const first = rows[0]!;
    const avatarUrl = await this.sign(first.caller_avatar_key);
    const push = callRingPush(callId, first, avatarUrl);
    let sent = 0;
    for (const r of rows) {
      try {
        sent += (await this.push.sendDataToUser(r.user_id, push)).sent;
      } catch (error) {
        this.logger.warn(`ring push to ${r.user_id} failed: ${(error as Error).message}`);
      }
    }
    this.logger.log(`ring push for call ${callId}: ${rows.length} people, ${sent} sent`);
  }

  private async sign(key: string | null): Promise<string | null> {
    if (!key) return null;
    try {
      return (await this.storage.presignDownload(key)).url;
    } catch {
      return null;
    }
  }
}

/** The ringing data push. Exported for tests. */
export function callRingPush(callId: string, r: RingRow, avatarUrl: string | null): DataPush {
  const caller = r.caller_name ?? 'Someone';
  const what = `Incoming ${kindWord(r.call_type)} call`;
  return {
    data: {
      kind: 'call',
      callId,
      chatId: r.chat_id,
      chatKind: r.chat_kind,
      type: r.call_type,
      caller: JSON.stringify({ id: r.caller_id, name: r.caller_name, avatarUrl }),
      ...(r.chat_kind === 'group' && r.chat_title ? { chatTitle: r.chat_title } : {}),
    },
    ttlSeconds: CALL_RING_TTL_SECONDS,
    // APNs-registered iPhones cannot be woken by data alone: a plain alert.
    apnsAlert: {
      title: r.chat_kind === 'group' ? `${caller} @ ${r.chat_title ?? 'Group'}` : caller,
      body: what,
      link: `mm://calls/${callId}`,
      collapseKey: `call-${callId}`,
      data: { kind: 'call', callId, chatId: r.chat_id, type: r.call_type },
    },
  };
}

/**
 * After a call rang someone and they did not answer (Backend-49), queued by
 * `app_call_finish()` / `app_call_timeout()` with exactly those people:
 *
 *   1. a silent data push `{ kind: "call.ended", callId, chatId, endReason }`
 *      (high priority, 45 s) so a phone whose app was woken by the ringing
 *      push stops ringing even with no WebSocket;
 *   2. "Missed video call from Anu", a normal notification, unless they muted
 *      the chat (Backend-36). The chat line is written either way.
 *
 * Never to anyone with a block either way with the caller.
 */
@Injectable()
export class CallMissedPushHandler {
  private readonly logger = new Logger(CallMissedPushHandler.name);

  constructor(
    private readonly db: DbService,
    private readonly push: PushService,
  ) {}

  async handle(job: ClaimedJob): Promise<void> {
    const callId = job.payload.callId;
    const userIds = job.payload.userIds;
    if (typeof callId !== 'string' || !Array.isArray(userIds) || !userIds.length) {
      this.logger.warn(`call_missed_push job ${job.id} has no callId or userIds`);
      return;
    }
    const ids = userIds.filter((u): u is string => typeof u === 'string');
    const rows = (
      await this.db.workerTx((tx) =>
        tx.execute<MissedRow>(sql`
          SELECT * FROM app_call_missed_targets(${callId}::uuid, ${`{${ids.join(',')}}`}::uuid[])
        `),
      )
    ).rows;

    for (const r of rows) {
      const { stop, notice } = missedCallPushes(callId, r);
      try {
        await this.push.sendDataToUser(r.user_id, stop);
        if (notice) await this.push.sendToUser(r.user_id, notice);
      } catch (error) {
        this.logger.warn(`missed call push to ${r.user_id} failed: ${(error as Error).message}`);
      }
    }
  }
}

/** The "stop ringing" data push and, unless muted, the missed-call notification. Exported for tests. */
export function missedCallPushes(callId: string, r: MissedRow): { stop: DataPush; notice: PushMessage | null } {
  const stop: DataPush = {
    data: { kind: 'call.ended', callId, chatId: r.chat_id, endReason: r.end_reason ?? 'missed' },
    ttlSeconds: CALL_RING_TTL_SECONDS,
  };
  if (r.muted) return { stop, notice: null };
  const caller = r.caller_name ?? 'someone';
  return {
    stop,
    notice: {
      title: r.chat_kind === 'group' ? (r.chat_title ?? 'Group') : (r.caller_name ?? 'Missed call'),
      body: `Missed ${kindWord(r.call_type)} call from ${caller}`,
      link: `mm://chats/${r.chat_id}`,
      collapseKey: `call-${callId}`,
      data: { kind: 'call_missed', callId, chatId: r.chat_id },
    },
  };
}
