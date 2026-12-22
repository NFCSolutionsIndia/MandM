import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { translatingPgErrors } from '../common/pg-errors.js';
import { ActorContext } from '../db/actor-context.js';
import { DbService, type Tx } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import {
  avatarMimeAllowed,
  chatMimeAllowed,
  isOctetStream,
  STATUS_UPLOAD,
  statusMimeAllowed,
  type CreateMemoryDto,
  type StartUploadDto,
} from './archive.dto.js';

/** What the app measured on the device, sent with `complete` (chat files, Backend-38). */
export type ClientMeasurements = { width?: number; height?: number; durationMs?: number };

type UploadPurpose = 'memory' | 'avatar' | 'chat' | 'chat_e2ee' | 'status';

const purposeOf = (s: {
  intended_chat_id: string | null;
  intended_avatar_vault_id: string | null;
  intended_status_vault_id: string | null;
  encrypted: boolean;
}): UploadPurpose =>
  s.intended_chat_id !== null
    ? (s.encrypted ? 'chat_e2ee' : 'chat')
    : s.intended_avatar_vault_id !== null
      ? 'avatar'
      : s.intended_status_vault_id !== null ? 'status' : 'memory';

/**
 * Memories and their media.
 *
 * Read the queries for what is NOT in them: no `WHERE vault_id = ?` guarding
 * access, no membership check, no ownership comparison. Row-level security
 * does that, and a handler that repeated it would be stating a rule in a
 * second place where it could later disagree with the first.
 */
@Injectable()
export class ArchiveService {
  private readonly logger = new Logger(ArchiveService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Create a memory.
   *
   * The unique key on `(author_id, client_id)` makes a retry after an
   * ambiguous failure return the SAME memory rather than a second copy. The
   * apps write locally and sync later; without this, one lost response is one
   * duplicated moment.
   */
  async createMemory(vaultId: string, body: CreateMemoryDto) {
    const actor = ActorContext.userId();

    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
      const existing = await tx.execute<{ id: string }>(sql`
        SELECT id FROM memories
         WHERE author_id = ${actor} AND client_id = ${body.clientId}
      `);

      if (existing.rows[0]) {
        // Not an error. The client asked for the same thing twice and gets
        // the same answer twice, which is what idempotent means.
        return { id: existing.rows[0].id, deduplicated: true };
      }

      const created = await tx.execute<{ id: string }>(sql`
        INSERT INTO memories
          (id, vault_id, author_id, title, note, occurred_at,
           occurred_precision, occasion, client_id)
        VALUES (uuid_generate_v7(), ${vaultId}, ${actor}, ${body.title ?? null},
                ${body.note ?? null}, ${body.occurredAt}, ${body.occurredPrecision},
                ${body.occasion ?? null}, ${body.clientId})
        RETURNING id
      `);

      const row = created.rows[0];

      // RETURNING came back empty: the INSERT policy refused it. The caller is
      // not a contributor to this vault, or the vault is not theirs at all.
      if (!row) {
        throw new NotFoundException('No such vault, or you may not add to it');
      }

      return { id: row.id, deduplicated: false };
      }),
    );
  }

  /** The timeline, newest first, by when it HAPPENED. */
  async listMemories(vaultId: string, limit: number, before?: Date) {
    const rows = await this.db.tx((tx) =>
      tx.execute<{
        id: string;
        title: string | null;
        note: string | null;
        occurred_at: Date;
        occurred_precision: string;
        occasion: string | null;
        is_favourite: boolean;
        media_count: string;
        created_at: Date;
      }>(sql`
        SELECT m.id, m.title, m.note, m.occurred_at, m.occurred_precision,
               m.occasion, m.is_favourite, m.created_at,
               count(a.id) FILTER (WHERE a.deleted_at IS NULL) AS media_count
          FROM memories m
          LEFT JOIN media_assets a ON a.memory_id = m.id
         WHERE m.vault_id = ${vaultId}
           AND m.deleted_at IS NULL
           ${before ? sql`AND m.occurred_at < ${before}` : sql``}
         GROUP BY m.id
         ORDER BY m.occurred_at DESC
         LIMIT ${limit}
      `),
    );

    return rows.rows.map((r) => ({
      id: r.id,
      title: r.title,
      note: r.note,
      occurredAt: r.occurred_at,
      occurredPrecision: r.occurred_precision,
      occasion: r.occasion,
      isFavourite: r.is_favourite,
      mediaCount: Number(r.media_count),
      createdAt: r.created_at,
    }));
  }

  /**
   * Begin an upload: check the quota, reserve a session, sign a URL.
   *
   * ═════════════════════════════════════════════════════════════════════════
   *  The quota is checked BEFORE a byte moves.
   * ═════════════════════════════════════════════════════════════════════════
   *
   * Checking afterwards would mean the product pays for storage it then has
   * to refuse — and telling somebody their video is over quota after they
   * waited twenty minutes on a mobile connection is its own kind of insult.
   */
  async startUpload(body: StartUploadDto) {
    const actor = ActorContext.userId();

    if (!this.storage.configured) {
      throw new ConflictException(
        'Object storage is not configured on this server.',
      );
    }

    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
      // Resuming: the same client id returns the same session rather than
      // stranding the parts already uploaded.
      const existing = await tx.execute<{
        id: string;
        intended_memory_id: string | null;
        intended_avatar_vault_id: string | null;
        intended_chat_id: string | null;
        intended_status_vault_id: string | null;
        storage_upload_id: string | null;
        status: string;
        encrypted: boolean;
      }>(sql`
        SELECT id, intended_memory_id, intended_avatar_vault_id, intended_chat_id,
               intended_status_vault_id, storage_upload_id, status, encrypted
          FROM upload_sessions
         WHERE user_id = ${actor} AND client_id = ${body.clientId}
      `);

      const quota = await tx.execute<{
        used: string;
        allowed: string;
      }>(sql`
        SELECT storage_used_bytes AS used, storage_quota_bytes AS allowed
          FROM users WHERE id = app_current_user()
      `);

      const q = quota.rows[0];
      if (!q) throw new NotFoundException();

      if (BigInt(q.used) + BigInt(body.bytes) > BigInt(q.allowed)) {
        throw new PayloadTooLargeException(
          'This upload would exceed your storage quota.',
        );
      }

      // A client id names ONE upload. Reusing it for the other purpose would
      // resume a session that writes somewhere else.
      const prior = existing.rows[0];
      if (prior && purposeOf(prior) !== body.purpose) {
        throw new ConflictException('That clientId is already used by a different upload.');
      }

      /**
       * Where the file goes. A memory upload: the memory's vault (the policy
       * decides whether the memory exists and is writable; an empty result
       * means it is not theirs). An avatar (BE-33): a vault the caller may
       * write to, which only decides storage placement.
       */
      let vaultId: string;
      let memoryId: string | null = null;
      // A chat file, in clear (Backend-38) or encrypted on the phone (Backend-53).
      const isChat = body.purpose === 'chat' || body.purpose === 'chat_e2ee';

      if (body.purpose === 'avatar') {
        vaultId = await this.avatarVault(tx, body.vaultId);
      } else if (body.purpose === 'status') {
        // A Status file (Backend-45): the caller's own vault, as an avatar.
        vaultId = await this.avatarVault(tx);
      } else if (isChat) {
        // A chat file (Backend-38): only a current member may send one. It is
        // stored in the sender's own vault, which decides placement and quota.
        await this.assertChatMember(tx, body.chatId!);
        vaultId = await this.avatarVault(tx);
      } else {
        const memory = await tx.execute<{ id: string; vault_id: string }>(sql`
          SELECT id, vault_id FROM memories
           WHERE id = ${body.memoryId!} AND deleted_at IS NULL
        `);

        const m = memory.rows[0];
        if (!m) throw new NotFoundException('No such memory');
        vaultId = m.vault_id;
        memoryId = m.id;
      }

      const sessionId = prior?.id;

      const session = sessionId
        ? prior
        : (
            await tx.execute<{ id: string }>(sql`
              INSERT INTO upload_sessions
                (id, user_id, client_id, intended_memory_id, intended_avatar_vault_id,
                 intended_chat_id, intended_status_vault_id, filename, bytes_total, status, expires_at,
                 encrypted)
              VALUES (uuid_generate_v7(), ${actor}, ${body.clientId},
                      ${memoryId}, ${body.purpose === 'avatar' ? vaultId : null},
                      ${isChat ? body.chatId! : null},
                      ${body.purpose === 'status' ? vaultId : null},
                      ${body.filename}, ${body.bytes},
                      'pending', now() + interval '24 hours',
                      ${body.purpose === 'chat_e2ee'})
              RETURNING id
            `)
          ).rows[0];

      if (!session) throw new ConflictException('Could not open an upload');

      /**
       * ═══════════════════════════════════════════════════════════════════
       *  A resumed session keeps the key it was already given.
       * ═══════════════════════════════════════════════════════════════════
       *
       * Minting a fresh asset id on every call would hand the client a
       * DIFFERENT object each time it retried — stranding every byte already
       * uploaded under the previous key, and leaving an orphan behind that
       * nothing in the database points at. That is the opposite of resuming,
       * and on a mobile connection it is the difference between finishing a
       * 4K video and starting it again from zero.
       */
      const priorKey = existing.rows[0]?.storage_upload_id ?? null;

      const assetId =
        (priorKey && this.storage.assetIdFromKey(priorKey)) ??
        (
          await tx.execute<{ id: string }>(sql`SELECT uuid_generate_v7() AS id`)
        ).rows[0].id;

      const key =
        priorKey ??
        (memoryId
          ? this.storage.key({ vaultId, memoryId, assetId, variant: 'original' })
          : isChat
            ? this.storage.chatKey({ vaultId, chatId: body.chatId!, assetId, variant: 'original' })
            : body.purpose === 'status'
              ? this.storage.statusKey({ vaultId, userId: actor!, assetId, variant: 'original' })
              : this.storage.avatarKey({ vaultId, userId: actor!, assetId, variant: 'original' }));

      await tx.execute(sql`
        UPDATE upload_sessions
           SET storage_upload_id = ${key}, status = 'uploading'
         WHERE id = ${session.id}
      `);

      const signed = await this.storage.presignUpload(
        key,
        body.contentType,
        body.bytes,
      );

      return {
        uploadId: session.id,
        assetId,
        storageKey: key,
        url: signed.url,
        method: 'PUT' as const,
        headers: {
          'content-type': body.contentType,
          'content-length': String(body.bytes),
        },
        expiresInSeconds: signed.expiresInSeconds,
      };
      }),
    );
  }

  /**
   * Finish an upload: verify the object, record the asset, charge the quota.
   *
   * The size written to `media_assets` comes from the STORE, not from the
   * client. A client that claimed 5 MB and uploaded 5 GB would otherwise
   * under-bill itself and over-run the quota — and a row describing an object
   * that is not there is a photograph that opens empty in 2046.
   */
  async completeUpload(
    uploadId: string,
    kind: string,
    contentType: string,
    measured: ClientMeasurements = {},
  ) {
    const actor = ActorContext.userId();

    const session = await this.db.tx((tx) =>
      tx.execute<{
        id: string;
        intended_memory_id: string | null;
        intended_avatar_vault_id: string | null;
        intended_chat_id: string | null;
        intended_status_vault_id: string | null;
        storage_upload_id: string | null;
        bytes_total: string;
        status: string;
        filename: string;
        encrypted: boolean;
      }>(sql`
        SELECT id, intended_memory_id, intended_avatar_vault_id, intended_chat_id,
               intended_status_vault_id, storage_upload_id, bytes_total, status, filename, encrypted
          FROM upload_sessions
         WHERE id = ${uploadId} AND user_id = ${actor}
      `),
    );

    const s = session.rows[0];
    if (
      !s ||
      !s.storage_upload_id ||
      !(s.intended_memory_id || s.intended_avatar_vault_id || s.intended_chat_id || s.intended_status_vault_id)
    ) {
      throw new NotFoundException('No such upload');
    }

    const isAvatar = s.intended_avatar_vault_id !== null;
    const isChat = s.intended_chat_id !== null;
    const isStatus = s.intended_status_vault_id !== null;
    const isEncrypted = isChat && s.encrypted;

    if (s.status === 'completed') {
      // Idempotent: the client retried a confirmation it had already made.
      const existing = await this.db.tx((tx) =>
        tx.execute<{ id: string }>(sql`
          SELECT id FROM media_assets WHERE storage_key = ${s.storage_upload_id}
        `),
      );
      return { assetId: existing.rows[0]?.id ?? null, deduplicated: true };
    }

    const object = await this.storage.head(s.storage_upload_id);

    if (!object) {
      throw new ConflictException(
        'That object is not in storage. The upload did not finish.',
      );
    }

    /**
     * The object is bigger than the client said it would be.
     *
     * `presignUpload` signs `ContentLength` in, so the store should have
     * refused this before it reached us — which makes arriving here a sign
     * that something is wrong with the signature, the store, or the client,
     * rather than ordinary traffic.
     *
     * Checked HERE so it says so. Left to the database it still fails, on
     * `ck_upload_bytes`, as a check violation translated into "That value is
     * not allowed here" — a 400 that tells an operator nothing and sends a
     * client away to guess which value.
     */
    if (BigInt(object.bytes) > BigInt(s.bytes_total)) {
      this.logger.error(
        `Upload ${s.id} declared ${s.bytes_total} bytes but the store holds ` +
          `${object.bytes}. Refusing to record it.`,
      );
      throw new PayloadTooLargeException(
        'The uploaded file is larger than the size this upload was opened for.',
      );
    }

    const mime = object.contentType ?? contentType;

    /**
     * An avatar is checked again on the way in (BE-33): what the store holds,
     * not what the client said at start. The size is already bounded by the
     * signed ContentLength and the check above.
     */
    if (isAvatar && (kind !== 'image' || !avatarMimeAllowed(mime))) {
      throw new BadRequestException({
        message: 'Validation failed',
        errors: [{ field: 'contentType', message: 'an avatar must be JPEG, PNG, WebP or HEIC' }],
      });
    }

    /**
     * A chat file (Backend-38, Backend-43): the type the store holds. A voice
     * note's 15 minutes is checked when it is sent as one, since an audio
     * file may be longer.
     */
    /**
     * An encrypted chat file (Backend-53): the store must hold octet-stream, as
     * signed at start. Its real type is inside the ciphertext, for the phone.
     */
    if (isEncrypted && (!['image', 'video', 'audio', 'document'].includes(kind) || !isOctetStream(mime))) {
      throw new BadRequestException({
        message: 'Validation failed',
        errors: [{ field: 'contentType', message: 'an encrypted file is application/octet-stream' }],
      });
    }
    if (isChat && !isEncrypted && (!['image', 'video', 'audio', 'document'].includes(kind) || !chatMimeAllowed(kind, mime))) {
      throw new BadRequestException({
        message: 'Validation failed',
        errors: [{ field: 'contentType', message: `is not a ${kind} type a chat accepts` }],
      });
    }
    /** A Status file (Backend-45): the type the store holds; a video at most 30 seconds (422). */
    if (isStatus) {
      if (!statusMimeAllowed(kind, mime)) {
        throw new BadRequestException({
          message: 'Validation failed',
          errors: [{ field: 'contentType', message: `is not a ${kind} type a Status accepts` }],
        });
      }
      if (kind === 'video' && (measured.durationMs === undefined || measured.durationMs > STATUS_UPLOAD.videoMaxMs)) {
        throw new UnprocessableEntityException({
          message: 'Validation failed',
          errors: [{
            field: 'durationMs',
            message: measured.durationMs === undefined
              ? 'a Status video needs its durationMs'
              : 'a Status video may be at most 30 seconds',
          }],
        });
      }
    }
    if (!isChat && kind === 'document') {
      throw new BadRequestException({
        message: 'Validation failed',
        errors: [{ field: 'kind', message: 'a document can only be sent in a chat' }],
      });
    }

    // The ETag is not a SHA-256 for a multipart upload, so this is a
    // placeholder the integrity sweep will replace with a real digest.
    // Recorded as unverified rather than as a lie.
    const checksum = (object.etag ?? '').padEnd(64, '0').slice(0, 64);

    return translatingPgErrors(() =>
      this.db.tx(async (tx) => {
      if (isChat) await this.assertChatMember(tx, s.intended_chat_id!);

      const asset = isStatus
        ? await tx.execute<{ id: string }>(sql`
            -- A Status file (Backend-45): no memory, no chat; readable through
            -- the status it is posted on (0044). Never in Media Hub or search.
            INSERT INTO media_assets
              (id, memory_id, purpose, vault_id, owner_id, kind, mime, bytes,
               width, height, duration_ms, storage_key, checksum_sha256, transcode_status)
            VALUES (${this.storage.assetIdFromKey(s.storage_upload_id!)}::uuid, NULL, 'status',
                    ${s.intended_status_vault_id}, ${actor}, ${kind}, ${mime}, ${object.bytes},
                    ${measured.width ?? null}, ${measured.height ?? null}, ${measured.durationMs ?? null},
                    ${s.storage_upload_id}, ${checksum}, 'pending')
            RETURNING id
          `)
        : isEncrypted
        ? await tx.execute<{ id: string }>(sql`
            -- An encrypted chat file (Backend-53): a chat file in every rule
            -- (read, expiry, quota), but only ciphertext: no name, no size on
            -- screen, never a thumbnail or transcode (ck_media_encrypted).
            INSERT INTO media_assets
              (id, memory_id, purpose, conversation_id, vault_id, owner_id, kind, mime, bytes,
               storage_key, checksum_sha256, transcode_status, encrypted)
            VALUES (${this.storage.assetIdFromKey(s.storage_upload_id!)}::uuid, NULL, 'chat',
                    ${s.intended_chat_id}, ${s.storage_upload_id!.split('/')[1]}::uuid, ${actor},
                    ${kind}, 'application/octet-stream', ${object.bytes},
                    ${s.storage_upload_id}, ${checksum}, 'skipped', true)
            RETURNING id
          `)
        : isChat
        ? await tx.execute<{ id: string }>(sql`
            -- A chat file: no memory, readable through the chat (0037). The
            -- vault is the one in the key, chosen at start (the sender's own).
            INSERT INTO media_assets
              (id, memory_id, purpose, conversation_id, vault_id, owner_id, kind, mime, bytes,
               width, height, duration_ms, storage_key, checksum_sha256, transcode_status, file_name)
            VALUES (${this.storage.assetIdFromKey(s.storage_upload_id!)}::uuid, NULL, 'chat',
                    ${s.intended_chat_id}, ${s.storage_upload_id!.split('/')[1]}::uuid, ${actor},
                    ${kind}, ${mime}, ${object.bytes},
                    ${measured.width ?? null}, ${measured.height ?? null},
                    ${measured.durationMs ?? null},
                    ${s.storage_upload_id}, ${checksum}, 'pending', ${s.filename})
            RETURNING id
          `)
        : isAvatar
        ? await tx.execute<{ id: string }>(sql`
            -- An avatar: no memory, only its uploader. The asset id is the
            -- one already in the key, so key and row agree.
            INSERT INTO media_assets
              (id, memory_id, purpose, vault_id, owner_id, kind, mime, bytes,
               storage_key, checksum_sha256, transcode_status)
            VALUES (${this.storage.assetIdFromKey(s.storage_upload_id!)}::uuid, NULL,
                    'avatar', ${s.intended_avatar_vault_id}, ${actor}, ${kind}, ${mime},
                    ${object.bytes}, ${s.storage_upload_id}, ${checksum}, 'pending')
            RETURNING id
          `)
        : await tx.execute<{ id: string }>(sql`
            INSERT INTO media_assets
              (id, memory_id, vault_id, owner_id, kind, mime, bytes,
               storage_key, checksum_sha256, transcode_status)
            SELECT uuid_generate_v7(), m.id, m.vault_id, ${actor}, ${kind},
                   ${mime}, ${object.bytes}, ${s.storage_upload_id}, ${checksum},
                   'pending'
              FROM memories m
             WHERE m.id = ${s.intended_memory_id}
            RETURNING id
          `);

      const row = asset.rows[0];
      if (!row) throw new NotFoundException(isAvatar || isChat || isStatus ? 'No such upload' : 'No such memory');

      await tx.execute(sql`
        UPDATE upload_sessions
           SET status = 'completed', bytes_received = ${object.bytes}
         WHERE id = ${s.id}
      `);

      /**
       * The quota moves in the SAME transaction as the row that caused it.
       *
       * A nightly recount would be a quota that is right once a day, which is
       * a quota a user can walk straight through for twenty-three hours.
       */
      await tx.execute(sql`
        UPDATE users
           SET storage_used_bytes = storage_used_bytes + ${object.bytes}
         WHERE id = app_current_user()
      `);

      return { assetId: row.id, deduplicated: false };
      }),
    );
  }

  /**
   * The vault an avatar file is stored in (BE-33). The caller's choice if
   * they may write to it, else their own vault: personal first, then the
   * oldest. It decides placement only; who may READ the file is its uploader
   * (`media_read`, 0034), whichever vault holds it.
   */
  private async avatarVault(tx: Tx, requested?: string): Promise<string> {
    const writable = sql`app_vault_role(v.id) IN ('contributor', 'admin', 'owner')`;

    const found = await tx.execute<{ id: string }>(
      requested
        ? sql`SELECT v.id FROM vaults v WHERE v.id = ${requested} AND ${writable}`
        : sql`
            SELECT v.id FROM vaults v
             WHERE ${writable} AND v.archived_at IS NULL
             ORDER BY (v.owner_id = app_current_user()) DESC,
                      (v.type = 'personal') DESC,
                      v.created_at, v.id
             LIMIT 1`,
    );

    const id = found.rows[0]?.id;
    if (id) return id;
    if (requested) throw new NotFoundException('No such vault, or you may not write to it');
    throw new ConflictException('You need a vault before you can upload a photo.');
  }

  /** A current member of the chat, else 404 (Backend-38). */
  private async assertChatMember(tx: Tx, chatId: string): Promise<void> {
    const r = await tx.execute<{ role: string | null }>(sql`SELECT app_chat_role(${chatId}) AS role`);
    if (!r.rows[0]?.role) throw new NotFoundException('No such chat');
  }

  /** A short-lived URL for one asset. */
  async mediaUrl(assetId: string) {
    const asset = await this.db.tx((tx) =>
      tx.execute<{ storage_key: string; mime: string; bytes: string; file_name: string | null; encrypted: boolean }>(sql`
        SELECT storage_key, mime, bytes, file_name, encrypted FROM media_assets
         WHERE id = ${assetId} AND deleted_at IS NULL
      `),
    );

    const a = asset.rows[0];

    // Not "forbidden" — "not found". The policy already decided this row does
    // not exist for this caller, and saying "you may not see this" would
    // confirm that it does.
    if (!a) throw new NotFoundException();

    // A chat document or audio file downloads under the name it was sent with (Backend-43).
    const signed = await this.storage.presignDownload(a.storage_key, undefined, a.file_name ?? undefined);

    return {
      url: signed.url,
      mime: a.mime,
      bytes: Number(a.bytes),
      fileName: a.file_name,
      // Backend-53: ciphertext; the key and hash are in the encrypted message.
      encrypted: a.encrypted,
      expiresInSeconds: signed.expiresInSeconds,
    };
  }
}
