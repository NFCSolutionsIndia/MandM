import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';

/** How often the sweep runs (Backend-45: every 15 minutes). */
export const STATUS_CLEANUP_EVERY_MS = 15 * 60 * 1000;

/**
 * The `status_cleanup` job (Backend-45, D-20 default: nothing is kept).
 *
 * Every 15 minutes: the files of expired or deleted updates (and Status
 * uploads never posted within 24 hours) are released from their owner's
 * storage and removed from the bucket; rows expired more than 30 days ago
 * are deleted. Readers never wait for this: every read already filters
 * `expires_at > now()`, and RLS hides an expired file.
 */
@Injectable()
export class StatusCleanup {
  private readonly logger = new Logger(StatusCleanup.name);
  private last = 0;

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
  ) {}

  /** Called on every worker tick; sweeps at most once per 15 minutes. */
  async run(now = Date.now()): Promise<boolean> {
    if (now - this.last < STATUS_CLEANUP_EVERY_MS) return false;
    this.last = now;
    await this.sweep(new Date(now));
    return true;
  }

  /** One sweep as of `now`. Returns the storage keys it removed. */
  async sweep(now: Date): Promise<string[]> {
    const keys = await this.db.workerTx(async (tx) => {
      const r = await tx.execute<{ storage_key: string }>(
        sql`SELECT storage_key FROM app_status_cleanup(${now.toISOString()}::timestamptz)`,
      );
      return r.rows.map((k) => k.storage_key);
    });
    if (keys.length && this.storage.configured) {
      for (const key of keys) {
        await this.storage.remove(key).catch((error: unknown) => {
          this.logger.warn(`status file not removed: ${(error as Error).message}`);
        });
      }
    }
    if (keys.length) this.logger.log(`status cleanup removed ${keys.length} file(s)`);
    return keys;
  }

  /** For tests: the next `run()` sweeps regardless of the last one. */
  reset(): void {
    this.last = 0;
  }
}
