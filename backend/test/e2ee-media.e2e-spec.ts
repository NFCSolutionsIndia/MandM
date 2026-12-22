import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { StorageService } from '../src/storage/storage.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-53: encrypted chat files (D-24). The phone encrypts with
 * AES-256-CTR and keeps the key and SHA-256 for the encrypted message; the
 * server stores bytes it cannot open, makes no thumbnail, keeps the D-21 sizes.
 *
 *   Asha ── direct chat ── Bina     (share the "Family" vault)
 *   Dev                             (in no chat with them)
 */

/** A store that keeps the bytes, so a "download" returns exactly what was put. */
class FakeStorage {
  readonly objects = new Map<string, { bytes: number; contentType: string; body?: Buffer }>();
  readonly signedUploads: { key: string; contentType: string }[] = [];
  get configured() {
    return true;
  }
  key(p: { vaultId: string; memoryId: string; assetId: string; variant?: string }) {
    return `vault/${p.vaultId}/memory/${p.memoryId}/asset/${p.assetId}/${p.variant ?? 'original'}`;
  }
  avatarKey(p: { vaultId: string; userId: string; assetId: string; variant?: string }) {
    return `vault/${p.vaultId}/avatar/${p.userId}/asset/${p.assetId}/${p.variant ?? 'original'}`;
  }
  chatKey(p: { vaultId: string; chatId: string; assetId: string; variant?: string }) {
    return `vault/${p.vaultId}/chat/${p.chatId}/asset/${p.assetId}/${p.variant ?? 'original'}`;
  }
  assetIdFromKey(key: string) {
    const parts = key.split('/');
    return parts[4] === 'asset' && parts[5] ? parts[5] : null;
  }
  async presignUpload(key: string, contentType: string) {
    this.signedUploads.push({ key, contentType });
    return { url: `https://fake.r2/${key}?signature=x`, expiresInSeconds: 86_400 };
  }
  async presignDownload(key: string, _ttl?: number, fileName?: string) {
    const name = fileName ? `&name=${encodeURIComponent(fileName)}` : '';
    return { url: `https://fake.r2/${key}?download=1${name}`, expiresInSeconds: 300 };
  }
  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { bytes: o.bytes, etag: 'abc123', contentType: o.contentType } : null;
  }
  async remove(key: string) {
    this.objects.delete(key);
  }
  /** What a GET of a signed download URL returns. */
  fetch(url: string): Buffer | undefined {
    const key = new URL(url).pathname.slice(1);
    return this.objects.get(key)?.body;
  }
}

type User = { token: string; id: string };

const OCTET = 'application/octet-stream';
const MB = 1024 * 1024;

/** What the phone does (Mobile-40): AES-256-CTR, key + iv + SHA-256 of the ciphertext go in the message. */
function encrypt(plain: Buffer) {
  const key = randomBytes(32);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-ctr', key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { body, key, iv, sha256: createHash('sha256').update(body).digest('base64') };
}

describe('Encrypted chat media (Backend-53)', () => {
  let app: INestApplication;
  let harness: Harness;
  const storage = new FakeStorage();

  const CODE = '424242';
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const http = () => request(app.getHttpServer());
  const as = (u: User) => ({
    get: (p: string) => http().get(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
    post: (p: string, body: object = {}) =>
      http().post(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
  });

  let asha: User, bina: User, dev: User;
  let familyVault: string;
  let direct: string;
  let photoId: string;
  let photo: ReturnType<typeof encrypt>;
  const photoPlain = Buffer.from('\xff\xd8\xff\xe0 pretend this is a JPEG of the Charminar '.repeat(64), 'latin1');

  async function signUp(email: string, name: string): Promise<User> {
    await q(
      `INSERT INTO email_otps (id, email, code_hash, expires_at)
       VALUES (uuid_generate_v7(), $1, $2, now() + interval '10 minutes')`,
      [email, hashToken(CODE)],
    );
    const res = await http().post('/api/v1/auth/verify').send({ email, code: CODE }).expect(200);
    await q(`UPDATE users SET name = $2, username = $3 WHERE id = $1`, [res.body.user.id, name, name.toLowerCase()]);
    return { token: res.body.accessToken, id: res.body.user.id };
  }

  async function vault(name: string, owner: User, ...others: User[]): Promise<string> {
    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, $2) RETURNING id`,
      [owner.id, name],
    );
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0].id, owner.id]);
    for (const o of others) {
      await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'contributor')`, [rows[0].id, o.id]);
    }
    return rows[0].id;
  }

  const start = (u: User, body: object) =>
    as(u).post('/uploads', {
      purpose: 'chat_e2ee', chatId: direct, filename: 'encrypted', contentType: OCTET,
      kind: 'image', bytes: 1000, clientId: randomUUID(), ...body,
    });

  /** chat_e2ee start → PUT the ciphertext → complete. Returns the asset id. */
  async function uploadEncrypted(u: User, kind: string, body: Buffer, extra: object = {}): Promise<string> {
    const s = await start(u, { kind, bytes: body.length, ...extra }).expect(201);
    expect(s.body.headers['content-type']).toBe(OCTET);
    storage.objects.set(s.body.storageKey, { bytes: body.length, contentType: OCTET, body });
    const done = await as(u).post(`/uploads/${s.body.uploadId}/complete`, { kind, contentType: OCTET }).expect(200);
    return done.body.assetId as string;
  }

  const used = async (u: User) =>
    Number((await q(`SELECT storage_used_bytes AS n FROM users WHERE id = $1`, [u.id])).rows[0].n);

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    delete process.env.REDIS_URL;
    harness = await connect();
    await resetDatabase(harness.ownerPool);

    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();
    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.init();
    await (app.getHttpAdapter().getInstance() as { ready(): Promise<void> }).ready();

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    dev = await signUp('dev@example.com', 'Dev');
    familyVault = await vault('Family', asha, bina);
    await vault('Dev home', dev);

    direct = (await as(asha).post('/chats/direct', { userId: bina.id }).expect(200)).body.chat.id;
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  it('step 1: an encrypted photo is stored as it came; the download is the same ciphertext, useless without the key', async () => {
    const before = await used(asha);
    photo = encrypt(photoPlain);
    photoId = await uploadEncrypted(asha, 'image', photo.body);

    // Signed for octet-stream, stored in the chat's place like any chat file.
    expect(storage.signedUploads.at(-1)).toMatchObject({ contentType: OCTET });
    expect(storage.signedUploads.at(-1)!.key).toContain(`/chat/${direct}/asset/${photoId}/`);

    const { rows } = await q(
      `SELECT purpose, encrypted, mime, kind, bytes, file_name, conversation_id, vault_id,
              transcode_status, thumb_key, preview_key, poster_key, blurhash, width, height, duration_ms
         FROM media_assets WHERE id = $1`,
      [photoId],
    );
    expect(rows[0]).toMatchObject({
      purpose: 'chat', encrypted: true, mime: OCTET, kind: 'image', bytes: String(photo.body.length),
      file_name: null, conversation_id: direct, vault_id: familyVault,
      transcode_status: 'skipped', thumb_key: null, preview_key: null, poster_key: null, blurhash: null,
      width: null, height: null, duration_ms: null,
    });

    const url = await as(asha).get(`/media/${photoId}/url`).expect(200);
    expect(url.body).toMatchObject({ mime: OCTET, bytes: photo.body.length, fileName: null, encrypted: true });
    const downloaded = storage.fetch(url.body.url)!;
    expect(downloaded.equals(photo.body)).toBe(true);
    expect(createHash('sha256').update(downloaded).digest('base64')).toBe(photo.sha256);

    // Unreadable without the key; readable with the key from the message.
    expect(downloaded.includes(Buffer.from('Charminar'))).toBe(false);
    const wrong = createDecipheriv('aes-256-ctr', randomBytes(32), photo.iv);
    expect(Buffer.concat([wrong.update(downloaded), wrong.final()]).equals(photoPlain)).toBe(false);
    const right = createDecipheriv('aes-256-ctr', photo.key, photo.iv);
    expect(Buffer.concat([right.update(downloaded), right.final()]).equals(photoPlain)).toBe(true);

    // Storage usage counts the encrypted size.
    expect((await used(asha)) - before).toBe(photo.body.length);
  });

  it('step 2: no thumbnail is made or queued; the database refuses one', async () => {
    const thumb = encrypt(randomBytes(3000));
    // The encrypted thumbnail is a second small upload, the message names both.
    const thumbId = await uploadEncrypted(asha, 'image', thumb.body);
    expect(thumbId).not.toBe(photoId);

    const jobs = await q(`SELECT kind FROM scheduled_jobs WHERE payload::text LIKE '%' || $1 || '%'`, [photoId]);
    expect(jobs.rows).toEqual([]);
    const pending = await q(
      `SELECT count(*)::int AS n FROM media_assets WHERE encrypted AND transcode_status <> 'skipped'`,
    );
    expect(pending.rows[0].n).toBe(0);

    for (const set of [
      `thumb_key = 'x'`, `poster_key = 'x'`, `preview_key = 'x'`, `blurhash = 'x'`,
      `transcode_status = 'pending'`, `mime = 'image/jpeg'`, `file_name = 'IMG_0001.jpg'`,
    ]) {
      await expect(q(`UPDATE media_assets SET ${set} WHERE id = $1`, [photoId])).rejects.toThrow(/ck_media_encrypted/);
    }
    await expect(
      q(`UPDATE media_assets SET purpose = 'memory' WHERE id = $1`, [photoId]),
    ).rejects.toThrow(/ck_media/);
  });

  it('step 3: a 101 MB encrypted document is 422 (D-21); a 17 MB photo too; 100 MB is fine', async () => {
    const big = await start(asha, { kind: 'document', bytes: 101 * MB }).expect(422);
    expect(big.body.errors[0]).toMatchObject({ field: 'bytes', message: 'a document may not exceed 100 MB' });
    const photoBig = await start(asha, { kind: 'image', bytes: 17 * MB }).expect(422);
    expect(photoBig.body.errors[0]).toMatchObject({ field: 'bytes', message: 'a photo may not exceed 16 MB' });
    await start(asha, { kind: 'document', bytes: 100 * MB }).expect(201);
    await start(asha, { kind: 'video', bytes: 100 * MB }).expect(201);
  });

  it('is application/octet-stream only, at start and in the store', async () => {
    const res = await start(asha, { contentType: 'image/jpeg' }).expect(400);
    expect(res.body.errors[0].field).toBe('contentType');

    // The store holds something else than was signed: refused on complete.
    const s = await start(asha, { bytes: 500 }).expect(201);
    storage.objects.set(s.body.storageKey, { bytes: 500, contentType: 'image/jpeg' });
    const done = await as(asha).post(`/uploads/${s.body.uploadId}/complete`, { kind: 'image', contentType: OCTET }).expect(400);
    expect(done.body.errors[0].field).toBe('contentType');
  });

  it('the server does not look inside: no type check, no name kept, a program is the phone\'s concern', async () => {
    const id = await uploadEncrypted(asha, 'document', randomBytes(2048), { filename: 'setup.exe' });
    const { rows } = await q(`SELECT file_name, mime FROM media_assets WHERE id = $1`, [id]);
    expect(rows[0]).toEqual({ file_name: null, mime: OCTET });
  });

  it('a clientId used for a clear chat upload cannot be resumed as an encrypted one, or the other way', async () => {
    const clientId = randomUUID();
    await start(asha, { clientId }).expect(201);
    await as(asha)
      .post('/uploads', {
        purpose: 'chat', chatId: direct, filename: 'a.jpg', contentType: 'image/jpeg', kind: 'image', bytes: 1000, clientId,
      })
      .expect(409);
    // The same request again resumes the same session and key.
    const again = await start(asha, { clientId }).expect(201);
    const first = await q(`SELECT id, encrypted FROM upload_sessions WHERE client_id = $1`, [clientId]);
    expect(first.rows).toEqual([{ id: again.body.uploadId, encrypted: true }]);
  });

  it('only a member of the chat may upload; before it is sent only the uploader can fetch it', async () => {
    await start(dev, {}).expect(404);
    await as(bina).get(`/media/${photoId}/url`).expect(404);
    await as(dev).get(`/media/${photoId}/url`).expect(404);
  });

  it('is never sent in a message in clear (its key belongs in an encrypted message, Backend-52)', async () => {
    const res = await as(asha)
      .post(`/chats/${direct}/messages`, { clientId: randomUUID(), kind: 'photo', mediaId: photoId })
      .expect(422);
    expect(res.body.errors[0]).toMatchObject({ field: 'mediaId', message: 'is an encrypted file; send it in an encrypted message' });
  });

  it('Media Hub never lists it (chat files never are)', async () => {
    const list = await as(asha).get('/media?type=all').expect(200);
    expect(JSON.stringify(list.body)).not.toContain(photoId);
    const summary = await as(asha).get('/media/summary').expect(200);
    expect(summary.body).toMatchObject({ total: 0, photos: 0, videos: 0 });
  });
});
