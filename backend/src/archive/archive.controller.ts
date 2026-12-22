import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UnprocessableEntityException,
  type PipeTransform,
} from '@nestjs/common';
import { z } from 'zod';

import { ZodValidationPipe } from '../common/zod.pipe.js';
import { MEDIA_KIND } from '../shared/enums.js';
import {
  createMemorySchema,
  listMemoriesSchema,
  chatE2eeTooBig,
  isExecutableUpload,
  startUploadSchema,
  mediaHubQuerySchema,
  mediaHubSummarySchema,
  type CreateMemoryDto,
  type ListMemoriesDto,
  type MediaHubQueryDto,
  type MediaHubSummaryDto,
  type StartUploadDto,
} from './archive.dto.js';
import { ArchiveService } from './archive.service.js';
import { MediaHubService } from './media-hub.service.js';

/**
 * A program or script is refused before anything else is checked (Backend-43):
 * 422, not the 400 of an ordinary bad field, so the app can say "this type of
 * file can't be sent" rather than "something is wrong".
 *
 * An encrypted chat file (Backend-53) is not looked at: its type is checked on
 * the phone, which alone can read it. Over its D-21 size it is 422 here.
 */
class ChatUploadRulesPipe implements PipeTransform {
  transform(value: unknown) {
    const v = (value ?? {}) as {
      purpose?: unknown; filename?: unknown; contentType?: unknown; kind?: unknown; bytes?: unknown;
    };
    if (v.purpose === 'chat' && isExecutableUpload(v.filename, v.contentType)) {
      throw new UnprocessableEntityException({
        message: 'Validation failed',
        errors: [{ field: 'filename', message: 'programs and scripts cannot be sent in a chat' }],
      });
    }
    const tooBig = v.purpose === 'chat_e2ee' ? chatE2eeTooBig(v.kind, v.bytes) : null;
    if (tooBig) {
      throw new UnprocessableEntityException({
        message: 'Validation failed',
        errors: [{ field: 'bytes', message: tooBig }],
      });
    }
    return value;
  }
}

const completeUploadSchema = z.object({
  kind: z.enum(MEDIA_KIND),
  contentType: z.string().trim().min(1).max(128),
  /**
   * Optional, measured on the device (Backend-38): stored for chat files,
   * whose bubbles need the size and a voice note's length before anything
   * downloads. Ignored for memory and avatar uploads for now.
   */
  width: z.number().int().positive().max(20_000).optional(),
  height: z.number().int().positive().max(20_000).optional(),
  durationMs: z.number().int().nonnegative().max(24 * 60 * 60 * 1000).optional(),
});

/**
 * The archive endpoints the native apps call.
 *
 * Nothing here checks who may see what. The connection carries the actor and
 * sixty policies decide; a handler that re-stated the rule would be stating it
 * in a second place where it could later disagree with the first.
 */
@Controller()
export class ArchiveController {
  constructor(private readonly archive: ArchiveService) {}

  @Post('vaults/:vaultId/memories')
  @HttpCode(HttpStatus.CREATED)
  async createMemory(
    @Param('vaultId', ParseUUIDPipe) vaultId: string,
    @Body(new ZodValidationPipe(createMemorySchema)) body: CreateMemoryDto,
  ) {
    return this.archive.createMemory(vaultId, body);
  }

  @Get('vaults/:vaultId/memories')
  async listMemories(
    @Param('vaultId', ParseUUIDPipe) vaultId: string,
    @Query(new ZodValidationPipe(listMemoriesSchema)) query: ListMemoriesDto,
  ) {
    const memories = await this.archive.listMemories(
      vaultId,
      query.limit,
      query.before,
    );

    return {
      memories,
      // Keyset rather than an offset: an offset shifts under you when somebody
      // adds a memory mid-scroll, and this timeline is appended to constantly.
      nextBefore:
        memories.length === query.limit
          ? memories[memories.length - 1].occurredAt
          : null,
    };
  }

  /**
   * Start an upload. Returns a URL the client PUTs the file to directly.
   *
   * The bytes never pass through this server: a 4K video routed through a
   * request handler would hold it for minutes and a rolling deploy would
   * cancel somebody's upload.
   */
  @Post('uploads')
  @HttpCode(HttpStatus.CREATED)
  async startUpload(
    @Body(new ChatUploadRulesPipe(), new ZodValidationPipe(startUploadSchema)) body: StartUploadDto,
  ) {
    return this.archive.startUpload(body);
  }

  /** Confirm it landed. The size is read from the store, not from the client. */
  @Post('uploads/:uploadId/complete')
  @HttpCode(HttpStatus.OK)
  async completeUpload(
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Body(new ZodValidationPipe(completeUploadSchema))
    body: z.infer<typeof completeUploadSchema>,
  ) {
    return this.archive.completeUpload(uploadId, body.kind, body.contentType, {
      width: body.width,
      height: body.height,
      durationMs: body.durationMs,
    });
  }

  @Get('media/:assetId/url')
  async mediaUrl(@Param('assetId', ParseUUIDPipe) assetId: string) {
    return this.archive.mediaUrl(assetId);
  }
}

/**
 * The Media Hub (Backend-34): every photo and video in memories the caller
 * can read, newest first, for the app to group by date.
 *
 *   GET /media?source=all|received|sent&type=all|photo|video&cursor=&limit=
 *                                                 (60 by default, at most 120)
 *   GET /media/summary?source=all|received|sent  → { total, photos, videos }
 *
 * `received` / `sent`: photos and videos in delivered capsules (Backend-35).
 */
@Controller('media')
export class MediaHubController {
  constructor(private readonly hub: MediaHubService) {}

  @Get()
  async list(@Query(new ZodValidationPipe(mediaHubQuerySchema)) query: MediaHubQueryDto) {
    return this.hub.list(query);
  }

  @Get('summary')
  async summary(
    @Query(new ZodValidationPipe(mediaHubSummarySchema)) query: MediaHubSummaryDto,
  ) {
    return this.hub.summary(query.source);
  }
}
