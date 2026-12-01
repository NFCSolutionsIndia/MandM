import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { Tx } from '../../db/db.service.js';
import { deliveredCopy, failedCopy } from './notification-copy.js';
import { NotificationWriter } from './notification-writer.js';

type RecipientFacts = {
  owner_id: string;
  capsule_title: string | null;
  recipient_name: string;
  member_id: string | null;
  failed_channels: string[] | null;
}

/**
 * `capsule_delivered` and `capsule_failed`, told to the capsule's sender.
 *
 * Called by CapsuleDeliveryHandler inside the SAME transaction that records the
 * attempt's outcome, so a delivery cannot be recorded without its notification,
 * nor a notification written for a delivery that rolled back.
 *
 * One of each per recipient, by dedupe key: a capsule retried daily for five
 * days says "couldn't deliver" once, then once more if it finally gives up.
 */
@Injectable()
export class CapsuleNotices {
  constructor(private readonly writer: NotificationWriter) {}

  async delivered(tx: Tx, capsuleId: string, recipientId: string, channel: string): Promise<void> {
    const facts = await this.facts(tx, capsuleId, recipientId);
    if (!facts) return;

    const copy = deliveredCopy({
      recipientName: facts.recipient_name,
      channel,
      capsuleTitle: facts.capsule_title,
      failedChannels: facts.failed_channels ?? [],
    });

    const fallbackFrom = (facts.failed_channels ?? []).find((c) => c !== channel) ?? null;

    await this.writer.write(tx, {
      userId: facts.owner_id,
      type: 'capsule_delivered',
      payload: {
        ...copy,
        memberId: facts.member_id,
        actorName: facts.recipient_name,
        capsuleId,
        recipientId,
        channel,
        fallbackFrom,
      },
      deepLink: `mm://capsules/${capsuleId}`,
      dedupeKey: `capsule_delivered:${recipientId}`,
      channels: ['push'],
    });
  }

  /**
   * A recipient's attempt failed (`final: false`, once per recipient), or the
   * job ran out of retries (`final: true`, once per recipient).
   */
  async failed(
    tx: Tx,
    capsuleId: string,
    recipientId: string,
    channel: string,
    final: boolean,
  ): Promise<void> {
    const facts = await this.facts(tx, capsuleId, recipientId);
    if (!facts) return;

    const copy = failedCopy({
      recipientName: facts.recipient_name,
      channel,
      capsuleTitle: facts.capsule_title,
      final,
    });

    await this.writer.write(tx, {
      userId: facts.owner_id,
      type: 'capsule_failed',
      payload: {
        ...copy,
        memberId: facts.member_id,
        actorName: facts.recipient_name,
        capsuleId,
        recipientId,
        channel,
        final,
      },
      deepLink: `mm://capsules/${capsuleId}`,
      dedupeKey: `capsule_failed:${final ? 'final' : 'first'}:${recipientId}`,
      // Not suppressible, and the one a sender most needs to see: by email too.
      channels: ['push', 'email'],
    });
  }

  /**
   * After the job has gone `dead`: one final notice per recipient still not
   * delivered. Its own transaction, because the job's last attempt is already
   * recorded and committed by then.
   */
  async gaveUp(tx: Tx, capsuleId: string): Promise<void> {
    const pending = await tx.execute<{ id: string; channel: string }>(sql`
      SELECT r.id, r.preferred_channel AS channel
        FROM capsule_recipients r
       WHERE r.capsule_id = ${capsuleId} AND r.delivered_at IS NULL
    `);
    for (const r of pending.rows) {
      await this.failed(tx, capsuleId, r.id, r.channel, true);
    }
  }

  private async facts(tx: Tx, capsuleId: string, recipientId: string): Promise<RecipientFacts | null> {
    const result = await tx.execute<RecipientFacts>(sql`
      SELECT c.owner_id, c.title AS capsule_title,
             COALESCE(NULLIF(btrim(m.nickname), ''), m.name, r.name) AS recipient_name,
             m.id AS member_id,
             ARRAY(
               SELECT DISTINCT a.channel FROM delivery_attempts a
                WHERE a.capsule_id = r.capsule_id
                  AND a.recipient_id = r.id
                  AND a.status IN ('failed', 'bounced')
             )::text[] AS failed_channels
        FROM capsule_recipients r
        JOIN capsules c ON c.id = r.capsule_id
        LEFT JOIN members m ON m.id = r.member_id
       WHERE r.id = ${recipientId} AND r.capsule_id = ${capsuleId}
    `);
    return result.rows[0] ?? null;
  }
}
