import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';

import { WORKER_PG_POOL } from '../db/db.tokens.js';

/** The channel `app_call_queue_job()` NOTIFYs when a job is due now. */
export const JOBS_CHANNEL = 'mm_jobs';

const RECONNECT_MS = 5_000;

/**
 * Wakes the delivery loop the moment a job that cannot wait is queued
 * (Backend-49: the ringing push, which must reach a phone within 2 s, while
 * the loop may be in a 5 s idle sleep).
 *
 * One dedicated connection from the worker pool, LISTENing on `mm_jobs`. A
 * NOTIFY is only a nudge: the job itself is in `scheduled_jobs` and is
 * claimed as usual, so a nudge lost while reconnecting costs at most one
 * idle sleep, never a job.
 *
 * Only started by the worker's own loop (`WorkerService.start()`), so an API
 * process or a test that drives `tick()` holds no extra connection.
 */
@Injectable()
export class JobWaker implements OnModuleDestroy {
  private readonly logger = new Logger(JobWaker.name);
  private readonly listeners = new Set<() => void>();
  private client: PoolClient | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(@Inject(WORKER_PG_POOL) private readonly pool: Pool | null) {}

  onWake(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async listen(): Promise<void> {
    if (!this.pool || this.client || this.stopped) return;
    try {
      const client = await this.pool.connect();
      this.client = client;
      client.on('notification', (msg) => {
        if (msg.channel === JOBS_CHANNEL) this.wake();
      });
      client.on('error', (error: Error) => this.lost(error.message));
      await client.query(`LISTEN ${JOBS_CHANNEL}`);
      this.logger.log(`listening on ${JOBS_CHANNEL}`);
    } catch (error) {
      this.lost((error as Error).message);
    }
  }

  wake(): void {
    for (const listener of this.listeners) listener();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const client = this.client;
    this.client = null;
    if (client) {
      await client.query(`UNLISTEN ${JOBS_CHANNEL}`).catch(() => undefined);
      client.release();
    }
  }

  private lost(reason: string) {
    this.logger.warn(`${JOBS_CHANNEL}: ${reason}; listening again in ${RECONNECT_MS / 1000} s`);
    const client = this.client;
    this.client = null;
    // A broken connection must not go back into the pool.
    client?.release(true);
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.listen();
    }, RECONNECT_MS);
  }
}
