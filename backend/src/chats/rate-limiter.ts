import { Injectable, Logger } from '@nestjs/common';

import { ChatRedis } from './chat-redis.js';

/**
 * A fixed-window counter per key: "at most N in S seconds" (Backend-39,
 * username search). Shared across API instances through Redis when there is
 * one; otherwise per process, which is exact for a single instance.
 *
 * Fails open: if Redis cannot be reached the request is allowed, because a
 * search refused for an infrastructure fault is worse than one extra search.
 */
@Injectable()
export class RateLimiter {
  private readonly log = new Logger(RateLimiter.name);
  private readonly local = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly redis: ChatRedis) {}

  /** True if this hit is within the limit. */
  async hit(key: string, limit: number, seconds: number): Promise<boolean> {
    const pub = this.redis.pub;
    if (pub) {
      try {
        const window = Math.floor(Date.now() / (seconds * 1000));
        const k = `mm:rl:${key}:${window}`;
        const [[, count]] = (await pub.multi().incr(k).expire(k, seconds).exec()) as [[Error | null, number]];
        return Number(count) <= limit;
      } catch (error) {
        this.log.warn(`rate limit check failed: ${(error as Error).message}`);
        return true;
      }
    }

    const now = Date.now();
    const entry = this.local.get(key);
    if (!entry || entry.resetAt <= now) {
      this.local.set(key, { count: 1, resetAt: now + seconds * 1000 });
      if (this.local.size > 10_000) this.sweep(now);
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  }

  private sweep(now: number) {
    for (const [k, v] of this.local) if (v.resetAt <= now) this.local.delete(k);
  }
}
