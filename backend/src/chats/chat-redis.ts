import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';

import type { Env } from '../config/env.schema.js';

/**
 * The Redis connections chats share (Backend-37), or none.
 *
 * Two clients, because a connection that has SUBSCRIBEd can do nothing else:
 * `pub` publishes events and keeps presence, `sub` only listens.
 *
 * Without `REDIS_URL` both are null and everything stays in this process —
 * correct for one API instance, wrong for two (a message sent through
 * instance A would never reach a socket on instance B). Production with more
 * than one instance must set it.
 */
@Injectable()
export class ChatRedis implements OnModuleDestroy {
  private readonly log = new Logger(ChatRedis.name);

  /** This process, so presence can tell its own sockets from another instance's. */
  readonly instanceId = randomUUID();

  readonly pub: Redis | null;
  readonly sub: Redis | null;

  constructor(config: ConfigService<Env, true>) {
    const url = config.get('REDIS_URL', { infer: true });
    if (!url) {
      this.pub = null;
      this.sub = null;
      return;
    }
    const options = {
      // Commands made while reconnecting wait instead of failing at once;
      // a chat event that cannot be published is logged and dropped.
      maxRetriesPerRequest: 2,
      lazyConnect: false,
    };
    this.pub = new Redis(url, options);
    this.sub = new Redis(url, options);
    for (const [name, client] of [['pub', this.pub], ['sub', this.sub]] as const) {
      // ioredis emits 'error' on every failed reconnect; unhandled, that would
      // crash the process. Log it — REST keeps working without Redis.
      client.on('error', (error: Error) => this.log.warn(`redis ${name}: ${error.message}`));
    }
  }

  get enabled(): boolean {
    return this.pub !== null;
  }

  async onModuleDestroy() {
    await Promise.allSettled([this.pub?.quit(), this.sub?.quit()]);
  }
}
