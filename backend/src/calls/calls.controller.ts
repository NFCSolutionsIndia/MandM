import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';

import { Public } from '../auth/auth.guard.js';
import { ZodValidationPipe } from '../common/zod.pipe.js';
import {
  callHistorySchema,
  startCallSchema,
  type CallHistoryDto,
  type StartCallDto,
} from './calls.dto.js';
import { CallsService } from './calls.service.js';

/** `POST /chats/{id}/calls` lives with chats in the URL, and with calls here. */
@Controller('chats')
export class ChatCallsController {
  constructor(private readonly calls: CallsService) {}

  /**
   * `POST /chats/{id}/calls { type: "voice" | "video" }` → 201 `{ call, token, url }`,
   * or 200 with the group call already going on (join it). 403 not allowed or
   * blocked; 409 busy, call_full; 404 not a member; 503 calls not configured.
   */
  @Post(':id/calls')
  async start(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(startCallSchema)) body: StartCallDto,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const { created, ...result } = await this.calls.start(id, body);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return result;
  }
}

/** Calls (Backend-48, D-23). Every route is for the signed-in user; a call in a chat they are not in is a 404. */
@Controller('calls')
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  /** `GET /calls?cursor=&limit=30`: my call history, newest first. */
  @Get()
  async history(@Query(new ZodValidationPipe(callHistorySchema)) query: CallHistoryDto) {
    return this.calls.history(query);
  }

  /** `POST /calls/{id}/accept` → `{ call, token, url }`. 409 call_ended, call_full. */
  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  async accept(@Param('id', ParseUUIDPipe) id: string) {
    return this.calls.accept(id);
  }

  /** `POST /calls/{id}/decline` → 204. A direct call ends as declined. */
  @Post(':id/decline')
  @HttpCode(HttpStatus.NO_CONTENT)
  async decline(@Param('id', ParseUUIDPipe) id: string) {
    await this.calls.decline(id);
  }

  /** `POST /calls/{id}/end` → 204. Direct: ends for both. Group: I leave; the last one out ends it. */
  @Post(':id/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  async end(@Param('id', ParseUUIDPipe) id: string) {
    await this.calls.end(id);
  }

  /** `POST /calls/{id}/token` → `{ token, url }`: refresh, or rejoin after a network drop. */
  @Post(':id/token')
  @HttpCode(HttpStatus.OK)
  async token(@Param('id', ParseUUIDPipe) id: string) {
    return this.calls.token(id);
  }
}

/**
 * `POST /webhooks/livekit` (Backend-48). No session: LiveKit signs each call
 * with our API key and secret, checked against the exact body (401 if it
 * does not match). The body arrives as `application/webhook+json` text.
 */
@Public()
@Controller('webhooks')
export class LiveKitWebhookController {
  constructor(private readonly calls: CallsService) {}

  @Post('livekit')
  @HttpCode(HttpStatus.OK)
  async livekit(@Body() body: unknown, @Headers('authorization') authorization: string | undefined) {
    return this.calls.webhook(typeof body === 'string' ? body : JSON.stringify(body ?? {}), authorization);
  }
}
