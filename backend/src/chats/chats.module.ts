import { Module } from '@nestjs/common';

import { BlocksController } from './blocks.controller.js';
import { BlocksService } from './blocks.service.js';
import { ChatEvents } from './chat-events.js';
import { ChatInfoService } from './chat-info.service.js';
import { ChatGateway } from './chat.gateway.js';
import { ChatRedis } from './chat-redis.js';
import { ChatRequestsController, UserSearchController } from './chat-requests.controller.js';
import { ChatRequestsService } from './chat-requests.service.js';
import { ChatsController, MessagesController, UserProfileController } from './chats.controller.js';
import { ChatsService } from './chats.service.js';
import { PresenceService } from './presence.service.js';
import { RateLimiter } from './rate-limiter.js';

/**
 * Chats: REST (Backend-36), the WebSocket at /api/v1/ws with Redis fan-out and
 * presence (Backend-37), username search and chat requests (Backend-39), contact info,
 * media/links/docs and search inside a chat (Backend-41), block and report (Backend-42),
 * group admin roles and member profiles (Backend-47).
 * Push (Backend-38/39) runs in the worker off jobs queued with each change.
 */
@Module({
  controllers: [
    ChatsController,
    MessagesController,
    ChatRequestsController,
    UserSearchController,
    BlocksController,
    UserProfileController,
  ],
  providers: [
    ChatRedis,
    ChatEvents,
    PresenceService,
    RateLimiter,
    ChatsService,
    ChatRequestsService,
    ChatInfoService,
    BlocksService,
    ChatGateway,
  ],
  exports: [ChatsService, ChatEvents, PresenceService],
})
export class ChatsModule {}
