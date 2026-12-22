import { Module, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance } from 'fastify';

import { ChatsModule } from '../chats/chats.module.js';
import { CallsController, ChatCallsController, LiveKitWebhookController } from './calls.controller.js';
import { CallsService } from './calls.service.js';
import { LiveKitService } from './livekit.service.js';

/** LiveKit posts its webhooks as `application/webhook+json`. */
export const LIVEKIT_WEBHOOK_TYPE = 'application/webhook+json';

/**
 * Voice and video calls (Backend-48, UserStory-21, D-23): start, accept,
 * decline, end, rejoin, history, LiveKit tokens and webhook. The ring
 * timeout runs in the worker (`call_timeout` job). Ringing events and push
 * are Backend-49.
 */
@Module({
  imports: [ChatsModule],
  controllers: [ChatCallsController, CallsController, LiveKitWebhookController],
  providers: [CallsService, LiveKitService],
})
export class CallsModule implements OnModuleInit {
  constructor(private readonly http: HttpAdapterHost) {}

  /**
   * The webhook's signature covers the exact bytes, so its body is kept as
   * text rather than parsed. Registered before the server is ready.
   */
  onModuleInit(): void {
    const fastify = this.http.httpAdapter?.getInstance?.() as FastifyInstance | undefined;
    if (!fastify?.addContentTypeParser || fastify.hasContentTypeParser(LIVEKIT_WEBHOOK_TYPE)) return;
    fastify.addContentTypeParser(LIVEKIT_WEBHOOK_TYPE, { parseAs: 'string' }, (_req, body, done) => {
      done(null, body);
    });
  }
}
