import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { hashToken } from '../auth/tokens.js';
import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { DbService } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import type {
  ListReceivedDto,
  OpenUploadCompleteDto,
  OpenUploadDto,
} from './capsules.dto.js';
import { signCover } from './capsule-cover.js';
import { CapsulesService } from './capsules.service.js';
import { OpenUploadsService } from './open-uploads.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Signed avatar URLs on the list live as long as the opened capsule's. */
const AVATAR_TTL_SECONDS = 3600;

/**
 * Capsules sent to the signed-in user (BE-30).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  The recipient side, with a session instead of a link.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Which capsules are "mine" is decided by the database (migration 0031): a
 * recipient row is linked to an account only after delivery, by a VERIFIED
 * email or phone, or by "save to my account" with the link's token. Every
 * read goes through a SECURITY DEFINER function keyed on the session's user
 * that refuses anything not yet delivered, so a sealed capsule shows nothing,
 * not even its title.
 *
 * Opening, replying and attaching reuse the token paths unchanged: the
 * database hands back the caller's own row's token hash and the same
 * functions run. One implementation, so the app and the link can never
 * disagree about what a recipient may do.
 */
@Injectable()
export class ReceivedCapsulesService {
  private readonly logger = new Logger(ReceivedCapsulesService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    private readonly capsules: CapsulesService,
    private readonly uploads: OpenUploadsService,
  ) {}

  async list(query: ListReceivedDto) {
    let before: [string, string] | null = null;
    if (query.cursor) {
      const [at, id] = decodeCursor(query.cursor, ['s', 's']) as [string, string];
      if (!UUID.test(id) || Number.isNaN(Date.parse(at))) {
        throw new BadRequestException({
          message: 'Validation failed',
          errors: [{ field: 'cursor', message: 'is not a cursor this endpoint issued' }],
        });
      }
      before = [at, id];
    }

    const rows = await this.db.tx(async (tx) => {
      // An address verified after the capsule arrived still finds it.
      await tx.execute(sql`SELECT app_claim_received()`);

      const result = await tx.execute<{
        id: string;
        title: string | null;
        sender_name: string | null;
        sender_avatar_key: string | null;
        delivered_at: Date | string | null;
        opened_at: Date | string | null;
        cover_kind: string | null;
        cover_key: string | null;
        cover_thumb_key: string | null;
        cover_poster_key: string | null;
      }>(sql`
        SELECT * FROM app_received_capsules(
          ${before?.[0] ?? null}::timestamptz, ${before?.[1] ?? null}::uuid,
          ${query.limit + 1})
      `);
      return result.rows;
    });

    const page = rows.slice(0, query.limit);
    const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

    const items = await Promise.all(
      page.map(async (r) => ({
        id: r.id,
        title: r.title,
        from: {
          name: r.sender_name,
          avatarUrl: await this.avatarUrl(r.sender_avatar_key),
        },
        deliveredAt: iso(r.delivered_at),
        openedAt: iso(r.opened_at),
        // The cover the sender chose, else the first memory's (BE-32).
        ...(await signCover(
          this.storage,
          {
            kind: r.cover_kind,
            storage_key: r.cover_key,
            thumb_key: r.cover_thumb_key,
            poster_key: r.cover_poster_key,
          },
          this.logger,
        )),
      })),
    );

    const last = page[page.length - 1];
    return {
      items,
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor([iso(last.delivered_at) ?? '', last.id])
          : null,
    };
  }

  /** The same content as `GET /open/{token}`, and it records the opening. */
  async open(capsuleId: string) {
    return this.capsules.openByHash(await this.hashFor(capsuleId));
  }

  async reply(capsuleId: string, body: string | undefined, mediaId?: string) {
    return this.capsules.replyByHash(await this.hashFor(capsuleId), body, mediaId);
  }

  async startUpload(capsuleId: string, body: OpenUploadDto) {
    return this.uploads.startByHash(await this.hashFor(capsuleId), body);
  }

  async completeUpload(capsuleId: string, uploadId: string, body: OpenUploadCompleteDto) {
    return this.uploads.completeByHash(await this.hashFor(capsuleId), uploadId, body);
  }

  /**
   * "Save to my account": the signed-in user opened the link in the app.
   * 404 for any bad or undelivered token (the same flat answer as the link
   * itself), 409 if another account already saved it.
   */
  async claim(rawToken: string) {
    const result = await this.db.tx((tx) =>
      tx.execute<{ r: { capsuleId: string } | { error: 'taken' } | null }>(sql`
        SELECT app_claim_recipient_by_token(${hashToken(rawToken)}) AS r
      `),
    );

    const r = result.rows[0]?.r;
    if (!r) throw new NotFoundException();
    if ('error' in r) {
      throw new ConflictException('This capsule is already saved to another account.');
    }

    this.logger.log(`Received capsule ${r.capsuleId} saved to an account by link`);
    return { id: r.capsuleId };
  }

  /** The caller's own credential for one capsule, or 404. */
  private async hashFor(capsuleId: string): Promise<string> {
    const result = await this.db.tx((tx) =>
      tx.execute<{ h: string | null }>(sql`
        SELECT app_received_token_hash(${capsuleId}) AS h
      `),
    );
    const hash = result.rows[0]?.h;
    if (!hash) throw new NotFoundException();
    return hash;
  }

  private async avatarUrl(key: string | null): Promise<string | null> {
    if (!key) return null;
    try {
      return (await this.storage.presignDownload(key, AVATAR_TTL_SECONDS)).url;
    } catch (error) {
      this.logger.warn(`sender avatar not signed: ${(error as Error).message}`);
      return null;
    }
  }
}
