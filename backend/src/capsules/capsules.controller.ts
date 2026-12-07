import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { Public } from '../auth/auth.guard.js';
import { ZodValidationPipe } from '../common/zod.pipe.js';
import {
  addRecipientSchema,
  attachMemoriesSchema,
  claimReceivedSchema,
  createCapsuleSchema,
  listCapsulesSchema,
  listReceivedSchema,
  listRepliesSchema,
  openUploadCompleteSchema,
  openUploadSchema,
  replySchema,
  updateCapsuleSchema,
  type AddRecipientDto,
  type AttachMemoriesDto,
  type ClaimReceivedDto,
  type CreateCapsuleDto,
  type ListCapsulesDto,
  type ListReceivedDto,
  type ListRepliesDto,
  type OpenUploadCompleteDto,
  type OpenUploadDto,
  type ReplyDto,
  type UpdateCapsuleDto,
} from './capsules.dto.js';
import { CapsulesService } from './capsules.service.js';
import { OpenUploadsService } from './open-uploads.service.js';
import { ReceivedCapsulesService } from './received-capsules.service.js';

/**
 * The capsule endpoints — the sender's side.
 *
 * As everywhere else here, nothing in this file decides who may see what.
 * The connection carries the actor and the policies decide.
 */
@Controller()
export class CapsulesController {
  constructor(private readonly capsules: CapsulesService) {}

  @Post('vaults/:vaultId/capsules')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Param('vaultId', ParseUUIDPipe) vaultId: string,
    @Body(new ZodValidationPipe(createCapsuleSchema)) body: CreateCapsuleDto,
  ) {
    return this.capsules.create(vaultId, body);
  }

  @Get('vaults/:vaultId/capsules')
  async list(
    @Param('vaultId', ParseUUIDPipe) vaultId: string,
    @Query(new ZodValidationPipe(listCapsulesSchema)) query: ListCapsulesDto,
  ) {
    return this.capsules.list(vaultId, query.limit, query.state);
  }

  @Get('capsules/:capsuleId')
  async get(@Param('capsuleId', ParseUUIDPipe) capsuleId: string) {
    return this.capsules.get(capsuleId);
  }

  /** What recipients wrote back. The capsule's owner only (BE-25). */
  @Get('capsules/:capsuleId/replies')
  async replies(
    @Param('capsuleId', ParseUUIDPipe) capsuleId: string,
    @Query(new ZodValidationPipe(listRepliesSchema)) query: ListRepliesDto,
  ) {
    return this.capsules.replies(capsuleId, query);
  }

  @Patch('capsules/:capsuleId')
  async update(
    @Param('capsuleId', ParseUUIDPipe) capsuleId: string,
    @Body(new ZodValidationPipe(updateCapsuleSchema)) body: UpdateCapsuleDto,
  ) {
    return this.capsules.update(capsuleId, body);
  }

  @Post('capsules/:capsuleId/recipients')
  @HttpCode(HttpStatus.CREATED)
  async addRecipient(
    @Param('capsuleId', ParseUUIDPipe) capsuleId: string,
    @Body(new ZodValidationPipe(addRecipientSchema)) body: AddRecipientDto,
  ) {
    return this.capsules.addRecipient(capsuleId, body);
  }

  @Delete('capsules/:capsuleId/recipients/:recipientId')
  async removeRecipient(
    @Param('capsuleId', ParseUUIDPipe) capsuleId: string,
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
  ) {
    return this.capsules.removeRecipient(capsuleId, recipientId);
  }

  @Post('capsules/:capsuleId/memories')
  async attachMemories(
    @Param('capsuleId', ParseUUIDPipe) capsuleId: string,
    @Body(new ZodValidationPipe(attachMemoriesSchema)) body: AttachMemoriesDto,
  ) {
    return this.capsules.attachMemories(capsuleId, body);
  }

  /** The moment the product is about. */
  @Post('capsules/:capsuleId/seal')
  @HttpCode(HttpStatus.OK)
  async seal(@Param('capsuleId', ParseUUIDPipe) capsuleId: string) {
    return this.capsules.seal(capsuleId);
  }

  @Post('capsules/:capsuleId/cancel')
  @HttpCode(HttpStatus.OK)
  async cancel(@Param('capsuleId', ParseUUIDPipe) capsuleId: string) {
    return this.capsules.cancel(capsuleId);
  }
}

/**
 * The recipient's side.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  `@Public()` here is the whole point, not an oversight.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The person opening a capsule may have been eleven years old when it was
 * written, may have no account, and may be reading it because the sender has
 * died. Requiring them to sign up first would put a registration form between
 * a child and a message from their mother.
 *
 * The token is the whole credential, and both of these resolve it through
 * SECURITY DEFINER functions that refuse any capsule which is not already
 * delivered — so a token obtained early opens nothing.
 */
@Controller('open')
@Public()
export class CapsuleOpenController {
  constructor(
    private readonly capsules: CapsulesService,
    private readonly uploads: OpenUploadsService,
  ) {}

  @Get(':token')
  async open(@Param('token') token: string) {
    return this.capsules.open(token);
  }

  /** One photo or voice note for a reply, uploaded with the link (BE-26). */
  @Post(':token/uploads')
  @HttpCode(HttpStatus.CREATED)
  async startUpload(
    @Param('token') token: string,
    @Body(new ZodValidationPipe(openUploadSchema)) body: OpenUploadDto,
  ) {
    return this.uploads.start(token, body);
  }

  @Post(':token/uploads/:uploadId/complete')
  @HttpCode(HttpStatus.OK)
  async completeUpload(
    @Param('token') token: string,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Body(new ZodValidationPipe(openUploadCompleteSchema)) body: OpenUploadCompleteDto,
  ) {
    return this.uploads.complete(token, uploadId, body);
  }

  @Post(':token/reply')
  @HttpCode(HttpStatus.CREATED)
  async reply(
    @Param('token') token: string,
    @Body(new ZodValidationPipe(replySchema)) body: ReplyDto,
  ) {
    return this.capsules.reply(token, body.body, body.mediaId);
  }
}

/**
 * Capsules sent to the signed-in user (BE-30). A session, not a link: the
 * same capsule, opened from the app. Nothing is visible before delivery.
 *
 * `:capsuleId` is the capsule's id, which is what the push carries
 * (`mm://received-capsules/{id}`, BE-31).
 */
@Controller('me/received-capsules')
export class ReceivedCapsulesController {
  constructor(private readonly received: ReceivedCapsulesService) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(listReceivedSchema)) query: ListReceivedDto,
  ) {
    return this.received.list(query);
  }

  /** "Save to my account" from a link opened while signed in. */
  @Post('claim')
  @HttpCode(HttpStatus.OK)
  async claim(@Body(new ZodValidationPipe(claimReceivedSchema)) body: ClaimReceivedDto) {
    return this.received.claim(body.token);
  }

  @Get(':capsuleId')
  async open(@Param('capsuleId', ParseUUIDPipe) capsuleId: string) {
    return this.received.open(capsuleId);
  }

  @Post(':capsuleId/uploads')
  @HttpCode(HttpStatus.CREATED)
  async startUpload(
    @Param('capsuleId', ParseUUIDPipe) capsuleId: string,
    @Body(new ZodValidationPipe(openUploadSchema)) body: OpenUploadDto,
  ) {
    return this.received.startUpload(capsuleId, body);
  }

  @Post(':capsuleId/uploads/:uploadId/complete')
  @HttpCode(HttpStatus.OK)
  async completeUpload(
    @Param('capsuleId', ParseUUIDPipe) capsuleId: string,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Body(new ZodValidationPipe(openUploadCompleteSchema)) body: OpenUploadCompleteDto,
  ) {
    return this.received.completeUpload(capsuleId, uploadId, body);
  }

  @Post(':capsuleId/reply')
  @HttpCode(HttpStatus.CREATED)
  async reply(
    @Param('capsuleId', ParseUUIDPipe) capsuleId: string,
    @Body(new ZodValidationPipe(replySchema)) body: ReplyDto,
  ) {
    return this.received.reply(capsuleId, body.body, body.mediaId);
  }
}
