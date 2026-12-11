import { Module } from '@nestjs/common';

import { ChatEvents } from './chat-events.js';
import { ChatGateway } from './chat.gateway.js';
import { ChatRedis } from './chat-redis.js';
import { ChatsController, MessagesController } from './chats.controller.js';
import { ChatsService } from './chats.service.js';
import { PresenceService } from './presence.service.js';

/**
 * Chats: REST (Backend-36), the WebSocket at /api/v1/ws with Redis fan-out and
 * presence (Backend-37). Push (Backend-38) runs in the worker off a job the
 * send queues.
 */
@Module({
  controllers: [ChatsController, MessagesController],
  providers: [ChatRedis, ChatEvents, PresenceService, ChatsService, ChatGateway],
  exports: [ChatsService, ChatEvents, PresenceService],
})
export class ChatsModule {}
