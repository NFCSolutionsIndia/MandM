import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';

import { ZodValidationPipe } from '../common/zod.pipe.js';
import { ChatRequestsService } from './chat-requests.service.js';
import {
  createChatRequestSchema,
  listChatRequestsSchema,
  userSearchSchema,
  type CreateChatRequestDto,
  type ListChatRequestsDto,
  type UserSearchDto,
} from './chats.dto.js';

/**
 * Chat requests (Backend-39, D-19): ask someone who is not family or already
 * connected to chat; they accept, or delete it without the sender knowing.
 */
@Controller('chat-requests')
export class ChatRequestsController {
  constructor(private readonly requests: ChatRequestsService) {}

  /**
   * `POST /chat-requests { userId }`
   * → 200 `{ chat }`: family/connected, or they had already asked you (accepted)
   * → 201 `{ request }`: a new request
   * → 409: you already asked and it is still open
   */
  @Post()
  async create(
    @Body(new ZodValidationPipe(createChatRequestSchema)) body: CreateChatRequestDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.requests.create(body.userId);
    reply.status(result.status);
    return result.body;
  }

  /** `GET /chat-requests?box=incoming|sent&cursor=&limit=20`: newest first. */
  @Get()
  async list(@Query(new ZodValidationPipe(listChatRequestsSchema)) query: ListChatRequestsDto) {
    return this.requests.list(query);
  }

  /** `GET /chat-requests/count` → `{ incoming }`, the badge on the Chats tab. */
  @Get('count')
  async count() {
    return this.requests.count();
  }

  /** `POST /chat-requests/{id}/accept` (the recipient) → `{ chat }`. */
  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  async accept(@Param('id', ParseUUIDPipe) id: string) {
    return this.requests.accept(id);
  }

  /** `DELETE /chat-requests/{id}`: the recipient deletes (silently), the sender cancels. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.requests.remove(id);
  }
}

/** `GET /users/search?q=` (Backend-39): anyone by username prefix. */
@Controller('users')
export class UserSearchController {
  constructor(private readonly requests: ChatRequestsService) {}

  @Get('search')
  async search(@Query(new ZodValidationPipe(userSearchSchema)) query: UserSearchDto) {
    return this.requests.search(query);
  }
}
