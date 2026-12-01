import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema.js';
import { CapsuleRepliesProducer } from './capsule-replies.producer.js';
import { NotificationDispatcher } from './notification-dispatcher.js';
import { OccasionRemindersProducer } from './occasion-reminders.producer.js';

/**
 * The notification producers that run on a clock rather than on a job (BE-15).
 *
 * Called once per worker tick. Each sweep is isolated: one failing never stops
 * the others, and none of them can stop capsule delivery, which runs first.
 *
 * `capsule_delivered` and `capsule_failed` are not here. They are written by
 * the delivery handler in the same transaction as the attempt they describe.
 */
@Injectable()
export class NotificationSweeps {
  private readonly logger = new Logger(NotificationSweeps.name);
  private readonly occasionEveryMs: number;
  private lastOccasionSweep = 0;

  constructor(
    private readonly replies: CapsuleRepliesProducer,
    private readonly occasions: OccasionRemindersProducer,
    private readonly dispatcher: NotificationDispatcher,
    config: ConfigService<Env, true>,
  ) {
    this.occasionEveryMs = config.get('WORKER_OCCASION_SWEEP_SECONDS', { infer: true }) * 1000;
  }

  /** Returns whether anything was written or sent. */
  async run(now = Date.now()): Promise<boolean> {
    let worked = false;

    worked = (await this.guard('replies', () => this.replies.sweep())) > 0 || worked;

    if (now - this.lastOccasionSweep >= this.occasionEveryMs) {
      this.lastOccasionSweep = now;
      worked = (await this.guard('occasions', () => this.occasions.sweep())) > 0 || worked;
    }

    worked = (await this.guard('email', () => this.dispatcher.sweep())) > 0 || worked;

    return worked;
  }

  /** Run the occasion sweep on the next tick, whatever the clock says. For tests and ops. */
  forceOccasionSweep(): void {
    this.lastOccasionSweep = 0;
  }

  private async guard(name: string, fn: () => Promise<number>): Promise<number> {
    try {
      return await fn();
    } catch (error) {
      this.logger.error(
        `Notification sweep "${name}" failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return 0;
    }
  }
}
