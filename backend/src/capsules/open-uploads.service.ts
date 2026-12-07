import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { hashToken } from '../auth/tokens.js';
import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import {
  REPLY_MEDIA,
  replyMimeAllowed,
  type OpenUploadCompleteDto,
  type OpenUploadDto,
} from './capsules.dto.js';

type StartResult =
  | { error: 'rate_limited' | 'quota' | 'conflict' }
  | { uploadId: string; storageKey: string; bytes: number; status: string };

type CompleteResult =
  | { error: 'too_large' }
  | { assetId: string; deduplicated: boolean };

/**
 * A photo or voice note on a reply, uploaded with the capsule link (BE-26).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  The token is the credential; the database decides.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The recipient has no account. Each step goes through a SECURITY DEFINER
 * function (migration 0029) that resolves the token, refuses any capsule not
 * yet delivered, rate-limits per recipient and checks the SENDER's quota:
 * the file lives in the sender's vault and is billed to them.
 *
 * Same direct-to-storage flow as `/uploads`: this signs a URL, the browser
 * PUTs the bytes to R2, and `complete` asks the store what actually landed.
 * Type and size are refused BEFORE anything is signed (the DTO), and the
 * signed URL commits the client to the declared size.
 */
@Injectable()
export class OpenUploadsService {
  private readonly logger = new Logger(OpenUploadsService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
  ) {}

  async start(rawToken: string, body: OpenUploadDto) {
    return this.startByHash(hashToken(rawToken), body);
  }

  /** The same, for a caller who already holds the hash (BE-30). */
  async startByHash(tokenHash: string, body: OpenUploadDto) {
    const result = await this.db.raw.execute<{ r: StartResult | null }>(sql`
      SELECT app_open_upload_start(${tokenHash}, ${body.clientId},
                                   ${body.filename}, ${body.bytes}) AS r
    `);

    const r = result.rows[0]?.r;
    if (!r) throw new NotFoundException();

    if ('error' in r) {
      switch (r.error) {
        case 'rate_limited':
          throw new HttpException(
            'Too many attachments from this link today. Please try again tomorrow.',
            HttpStatus.TOO_MANY_REQUESTS,
          );
        case 'quota':
          // The sender's storage is full; nothing the recipient can fix, so
          // said plainly rather than as their error.
          throw new PayloadTooLargeException(
            'There is no room for an attachment right now. You can still send words.',
          );
        default:
          throw new ConflictException('That upload id is already in use.');
      }
    }

    // A resumed session keeps its size: the signature must match the bytes
    // the session was opened for, not whatever this retry claims.
    const signed = await this.storage.presignUpload(
      r.storageKey,
      body.contentType,
      Number(r.bytes),
    );

    return {
      uploadId: r.uploadId,
      url: signed.url,
      method: 'PUT' as const,
      headers: { 'content-type': body.contentType },
      expiresInSeconds: signed.expiresInSeconds,
    };
  }

  async complete(rawToken: string, uploadId: string, body: OpenUploadCompleteDto) {
    return this.completeByHash(hashToken(rawToken), uploadId, body);
  }

  /** The same, for a caller who already holds the hash (BE-30). */
  async completeByHash(tokenHash: string, uploadId: string, body: OpenUploadCompleteDto) {

    const session = await this.db.raw.execute<{
      s: { storageKey: string; bytes: number; status: string } | null;
    }>(sql`SELECT app_open_upload_session(${tokenHash}, ${uploadId}) AS s`);

    const s = session.rows[0]?.s;
    if (!s) throw new NotFoundException();

    // Ask the store, not the client. A completed session is answered by the
    // function as idempotent, so only an unfinished one needs the object.
    const object = s.status === 'completed' ? null : await this.storage.head(s.storageKey);

    if (s.status !== 'completed') {
      if (!object) {
        throw new ConflictException('That file is not in storage. The upload did not finish.');
      }

      // What R2 recorded is the type that counts; the browser chose it at PUT.
      const stored = object.contentType ?? body.contentType;
      if (!replyMimeAllowed(body.kind, stored)) {
        throw new UnprocessableEntityException(`That is not a ${body.kind} a reply can carry.`);
      }
      if (object.bytes > REPLY_MEDIA[body.kind].maxBytes) {
        throw new PayloadTooLargeException('That file is too large for a reply.');
      }
    }

    const result = await this.db.raw.execute<{ r: CompleteResult | null }>(sql`
      SELECT app_open_upload_complete(
               ${tokenHash}, ${uploadId}, ${body.kind},
               ${object?.contentType ?? body.contentType},
               ${object?.bytes ?? 0}, ${object?.etag ?? null}) AS r
    `);

    const r = result.rows[0]?.r;
    if (!r) throw new NotFoundException();

    if ('error' in r) {
      this.logger.warn(`Reply upload ${uploadId} is larger than it was opened for; refused.`);
      throw new PayloadTooLargeException(
        'The uploaded file is larger than the size this upload was opened for.',
      );
    }

    return { mediaId: r.assetId, deduplicated: r.deduplicated };
  }
}
