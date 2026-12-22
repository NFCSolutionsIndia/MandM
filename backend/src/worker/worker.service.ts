import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import { CallMissedPushHandler, CallRingPushHandler } from './call-push.handler.js';
import { CallTimeoutHandler } from './call-timeout.handler.js';
import { CapsuleDeliveryHandler } from './capsule-delivery.handler.js';
import { ChatPushHandler, ChatRequestPushHandler } from './chat-push.handler.js';
import { JobQueueService, type ClaimedJob } from './job-queue.service.js';
import { JobWaker } from './job-waker.js';
import { NotificationSweeps } from './notifications/notification-sweeps.service.js';
import { StatusCleanup } from './status-cleanup.js';

/**
 * The loop.
 *
 * Deliberately a plain `while` with a sleep rather than a cron library or a
 * setInterval: a timer can overlap with itself when a batch runs long, and two
 * overlapping ticks on the delivery engine is the one thing the claim query is
 * protecting against. Sequential by construction is simpler than sequential by
 * configuration.
 */
@Injectable()
export class WorkerService implements OnApplicationShutdown {
  private readonly logger = new Logger(WorkerService.name);
  private readonly idleMs: number;

  private running = false;
  private stopping = false;
  /** Ends the current idle sleep early (a NOTIFY on mm_jobs, Backend-49). */
  private wakeUp: (() => void) | null = null;

  constructor(
    private readonly queue: JobQueueService,
    private readonly capsules: CapsuleDeliveryHandler,
    private readonly chatPush: ChatPushHandler,
    private readonly chatRequestPush: ChatRequestPushHandler,
    private readonly notifications: NotificationSweeps,
    private readonly statusCleanup: StatusCleanup,
    private readonly callTimeout: CallTimeoutHandler,
    private readonly callRingPush: CallRingPushHandler,
    private readonly callMissedPush: CallMissedPushHandler,
    private readonly waker: JobWaker,
    config: ConfigService<Env, true>,
  ) {
    this.idleMs = config.get('WORKER_IDLE_SECONDS', { infer: true }) * 1000;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    this.logger.log(`Delivery engine started as ${this.queue.workerId}`);

    // A call must ring now, not after the idle sleep.
    this.waker.onWake(() => this.wakeUp?.());
    await this.waker.listen();

    while (!this.stopping) {
      try {
        const worked = await this.tick();
        if (!worked) await this.sleep(this.idleMs);
      } catch (error) {
        // The loop itself must not die. A database blip should cost one tick,
        // not the delivery engine.
        this.logger.error(
          `Tick failed: ${(error as Error).message}`,
          (error as Error).stack,
        );
        await this.sleep(this.idleMs);
      }
    }

    this.logger.log('Delivery engine stopped.');
  }

  /**
   * One pass. Returns whether there was anything to do, so an empty queue
   * sleeps and a busy one keeps going without waiting.
   *
   * Exposed so the test suite can drive exactly one tick rather than racing a
   * background loop.
   */
  async tick(): Promise<boolean> {
    await this.queue.reap();

    const jobs = await this.queue.claim();

    // Deliveries first, then the notification sweeps (BE-15). The sweeps
    // never decide whether the loop sleeps: only jobs do, as before.
    try {
      if (jobs.length > 0) await this.runJobs(jobs);
    } finally {
      await this.notifications.run();
      // Status expiry (Backend-45): throttled to every 15 minutes.
      await this.statusCleanup.run();
    }

    return jobs.length > 0;
  }

  private async runJobs(jobs: ClaimedJob[]): Promise<void> {
    for (const job of jobs) {
      if (this.stopping) break;

      try {
        switch (job.kind) {
          case 'capsule_delivery':
            await this.capsules.handle(job);
            break;
          case 'chat_push':
            await this.chatPush.handle(job);
            break;
          case 'call_timeout':
            await this.callTimeout.handle(job);
            break;
          case 'call_ring_push':
            await this.callRingPush.handle(job);
            break;
          case 'call_missed_push':
            await this.callMissedPush.handle(job);
            break;
          case 'chat_invite_push':
            await this.chatRequestPush.handle(job);
            break;
          default:
            // Not a failure to retry: nothing will ever handle it. Let it die
            // rather than cycling through five pointless attempts.
            throw new Error(`No handler for job kind "${job.kind}"`);
        }

        await this.queue.complete(job.id);
      } catch (error) {
        const outcome = await this.queue.fail(job.id, job.attempts, (error as Error).message);

        // Out of retries: tell the sender, once, that we have stopped trying.
        if (outcome === 'dead' && job.kind === 'capsule_delivery') {
          await this.capsules.gaveUp(job).catch((e: Error) =>
            this.logger.error(`Could not write the final capsule_failed notice: ${e.message}`),
          );
        }
      }
    }
  }

  /**
   * Stop after the current job, not during it.
   *
   * ECS sends SIGTERM and waits. Finishing the job in hand means the lease is
   * released cleanly; killing mid-send would leave a reserved attempt that the
   * reaper has to wait out before anybody retries.
   */
  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    this.wakeUp?.();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wakeUp = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakeUp = done;
    });
  }
}
