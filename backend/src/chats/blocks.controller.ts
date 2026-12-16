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
} from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod.pipe.js';
import { BlocksService } from './blocks.service.js';
import {
  blockedListSchema,
  reportUserSchema,
  type BlockedListDto,
  type ReportUserDto,
} from './chats.dto.js';

/** Backend-42: block, unblock, list blocked people, report. */
@Controller('users')
export class BlocksController {
  constructor(private readonly blocks: BlocksService) {}

  /** `GET /users/me/blocked?cursor=&limit=50`: newest first. */
  @Get('me/blocked')
  async list(@Query(new ZodValidationPipe(blockedListSchema)) query: BlockedListDto) {
    return this.blocks.list(query);
  }

  /** `POST /users/{id}/block` → 204, idempotent. */
  @Post(':id/block')
  @HttpCode(HttpStatus.NO_CONTENT)
  async block(@Param('id', ParseUUIDPipe) id: string) {
    await this.blocks.block(id);
  }

  /** `DELETE /users/{id}/block` → 204, idempotent. */
  @Delete(':id/block')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unblock(@Param('id', ParseUUIDPipe) id: string) {
    await this.blocks.unblock(id);
  }

  /** `POST /users/{id}/report { reason, note?, block? }` → 201 { id, blocked }. */
  @Post(':id/report')
  @HttpCode(HttpStatus.CREATED)
  async report(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(reportUserSchema)) body: ReportUserDto,
  ) {
    return this.blocks.report(id, body);
  }
}
