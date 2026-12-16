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
  Put,
} from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod.pipe.js';
import {
  postStatusSchema,
  statusPrivacySchema,
  type PostStatusDto,
  type StatusPrivacyDto,
} from './statuses.dto.js';
import { StatusesService } from './statuses.service.js';

/**
 * Status (Backend-45, D-20 defaults): 24-hour photo, video and text updates,
 * seen by the author's contacts (or all but some, or only some).
 */
@Controller('statuses')
export class StatusesController {
  constructor(private readonly statuses: StatusesService) {}

  /** `POST /statuses` → 201 with `expiresAt` = 24 h later. Idempotent on clientId. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async post(@Body(new ZodValidationPipe(postStatusSchema, 422)) body: PostStatusDto) {
    return this.statuses.post(body);
  }

  /** `GET /statuses/feed` → `{ mine, recent, muted }`. */
  @Get('feed')
  async feed() {
    return this.statuses.feed();
  }

  @Get('privacy')
  async privacy() {
    return this.statuses.privacy();
  }

  /** `PUT /statuses/privacy { mode, userIds }`: applies to updates posted from now on. */
  @Put('privacy')
  async setPrivacy(@Body(new ZodValidationPipe(statusPrivacySchema, 422)) body: StatusPrivacyDto) {
    return this.statuses.setPrivacy(body);
  }

  @Put('mutes/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async mute(@Param('userId', ParseUUIDPipe) userId: string) {
    await this.statuses.mute(userId, true);
  }

  @Delete('mutes/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unmute(@Param('userId', ParseUUIDPipe) userId: string) {
    await this.statuses.mute(userId, false);
  }

  /** `GET /statuses/users/{userId}`: their live updates for me; 404 if none or not for me. */
  @Get('users/:userId')
  async ofUser(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.statuses.ofUser(userId);
  }

  /** `DELETE /statuses/{id}` → 204: the author only; the file goes with it. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.statuses.remove(id);
  }
}
