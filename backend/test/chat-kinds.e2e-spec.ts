import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { WebSocket } from 'ws';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { CHAT_WS_PATH } from '../src/chats/chat.gateway.js';
import { StorageService } from '../src/storage/storage.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-43: document, audio, contact, location and memory messages.
 *
 *   Asha ── direct chat ── Bina     (the chat under test; share the "Family" vault)
 *   Asha ── "Work" vault ── Carl    (Asha knows Carl; Bina does not)
 *   Dev                             (in no chat with them: 404 for files and memories)
 */

class FakeStorage {
  readonly objects = new Map<string, { bytes: number; contentType: string }>();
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
  async presignUpload(key: string) {
    return { url: `https://fake.r2/${key}?signature=x`, expiresInSeconds: 86_400 };
  }
  /** The file name shows in the URL, as the real store's Content-Disposition would. */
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
}

type User = { token: string; id: string };
type Frame = Record<string, unknown> & { type: string };

class Phone {
  readonly frames: Frame[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => this.frames.push(JSON.parse(data.toString()) as Frame));
  }
  static open(base: string, token: string): Promise<Phone> {
    const ws = new WebSocket(`${base}${CHAT_WS_PATH}`, { headers: { Authorization: `Bearer ${token}` } });
    const phone = new Phone(ws);
    return new Promise((resolve, reject) => {
      ws.once('open', () => resolve(phone));
      ws.once('error', reject);
    });
  }
  async next(match: (f: Frame) => boolean, timeoutMs = 3_000): Promise<Frame> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const i = this.frames.findIndex(match);
      if (i >= 0) return this.frames.splice(i, 1)[0]!;
      if (Date.now() > until) throw new Error(`no matching frame; had ${JSON.stringify(this.frames)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  close() {
    this.ws.close();
  }
}

const PDF = 'application/pdf';
const MB = 1024 * 1024;

describe('Chat message kinds (Backend-43)', () => {
  let app: INestApplication;
  let harness: Harness;
  let base: string;
  const storage = new FakeStorage();
  const phones: Phone[] = [];

  const CODE = '424242';
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const http = () => request(app.getHttpServer());
  const as = (u: User) => ({
    get: (p: string) => http().get(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
    post: (p: string, body: object = {}) =>
      http().post(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });

  let asha: User, bina: User, carl: User, dev: User;
  let familyVault: string, workVault: string, devVault: string;
  let direct: string;
  const sent: Record<string, string> = {};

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

  /** A memory with `photos` photos (the first one has a thumbnail). */
  async function memory(vaultId: string, author: User, title: string, photos = 2): Promise<string> {
    const { rows } = await q(
      `INSERT INTO memories (id, vault_id, author_id, title, note, occurred_at, client_id)
       VALUES (uuid_generate_v7(), $1, $2, $3, 'We walked to Charminar.', '2024-01-14T10:00:00Z', gen_random_uuid())
       RETURNING id`,
      [vaultId, author.id, title],
    );
    for (let i = 0; i < photos; i++) {
      await q(
        `INSERT INTO media_assets (id, memory_id, vault_id, owner_id, kind, mime, bytes, storage_key,
                                   thumb_key, checksum_sha256, sort_order)
         VALUES (uuid_generate_v7(), $1, $2, $3, 'image', 'image/jpeg', 1000, $4, $5, repeat('0', 64), $6)`,
        [rows[0].id, vaultId, author.id, `vault/${vaultId}/memory/${rows[0].id}/p${i}`,
         i === 0 ? `vault/${vaultId}/memory/${rows[0].id}/p${i}-thumb` : null, i],
      );
    }
    return rows[0].id;
  }

  /** POST /uploads (purpose chat) → "upload" → complete. Returns the asset id. */
  async function upload(
    u: User,
    f: { filename: string; contentType: string; kind: string; bytes?: number; durationMs?: number },
  ): Promise<string> {
    const bytes = f.bytes ?? 4096;
    const start = await as(u)
      .post('/uploads', {
        purpose: 'chat', chatId: direct, filename: f.filename, contentType: f.contentType,
        bytes, kind: f.kind, clientId: randomUUID(),
      })
      .expect(201);
    storage.objects.set(start.body.storageKey, { bytes, contentType: f.contentType });
    const done = await as(u)
      .post(`/uploads/${start.body.uploadId}/complete`, {
        kind: f.kind, contentType: f.contentType, ...(f.durationMs ? { durationMs: f.durationMs } : {}),
      })
      .expect(200);
    return done.body.assetId as string;
  }

  const send = (u: User, body: object, chatId = direct) =>
    as(u).post(`/chats/${chatId}/messages`, { clientId: randomUUID(), ...body });

  async function messageAs(u: User, id: string) {
    const res = await as(u).get(`/chats/${direct}/messages?limit=100`).expect(200);
    const m = res.body.items.find((i: { id: string }) => i.id === id);
    expect(m).toBeDefined();
    return m;
  }

  async function previewFor(u: User) {
    const res = await as(u).get('/chats').expect(200);
    return res.body.items.find((c: { id: string }) => c.id === direct).lastMessage.preview as string;
  }

  const phone = async (u: User) => {
    const p = await Phone.open(base, u.token);
    phones.push(p);
    await p.next((f) => f.type === 'hello');
    return p;
  };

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
    await app.listen(0, '127.0.0.1');
    base = `ws://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    carl = await signUp('carl@example.com', 'Carl');
    dev = await signUp('dev@example.com', 'Dev');
    familyVault = await vault('Family', asha, bina);
    workVault = await vault('Work', asha, carl);
    devVault = await vault('Dev home', dev);

    direct = (await as(asha).post('/chats/direct', { userId: bina.id }).expect(200)).body.chat.id;
  }, 90_000);

  afterAll(async () => {
    for (const p of phones) p.close();
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── document ───────────────────────────────────────────────────────────

  it('step 1: a PDF sent as a document reaches Bina with url, fileName, mimeType and sizeBytes', async () => {
    const b = await phone(bina);
    const usedBefore = (await q(`SELECT storage_used_bytes AS n FROM users WHERE id = $1`, [asha.id])).rows[0].n;

    const assetId = await upload(asha, { filename: 'Report.pdf', contentType: PDF, kind: 'document', bytes: 52_000 });
    const res = await send(asha, { kind: 'document', mediaId: assetId, body: 'Q3 numbers' }).expect(201);
    sent.doc = res.body.id;
    expect(res.body).toMatchObject({ kind: 'document', text: 'Q3 numbers' });
    expect(res.body.media).toMatchObject({
      id: assetId, type: 'document', fileName: 'Report.pdf', mimeType: PDF, sizeBytes: 52_000, thumbnailUrl: null,
    });
    expect(res.body.media.url).toContain('name=Report.pdf');

    // Live, and in Bina's history.
    const frame = await b.next((f) => f.type === 'message.new');
    expect(frame.message).toMatchObject({ kind: 'document', media: { fileName: 'Report.pdf', sizeBytes: 52_000 } });
    const m = await messageAs(bina, sent.doc);
    expect(m.media).toMatchObject({ type: 'document', fileName: 'Report.pdf', mimeType: PDF, sizeBytes: 52_000 });

    // The quota counts it, as a photo.
    const usedAfter = (await q(`SELECT storage_used_bytes AS n FROM users WHERE id = $1`, [asha.id])).rows[0].n;
    expect(Number(usedAfter) - Number(usedBefore)).toBe(52_000);
  });

  it('step 6: the chat list and the push say "📄 Report.pdf"', async () => {
    expect(await previewFor(bina)).toBe('📄 Report.pdf');
    expect(await previewFor(asha)).toBe('📄 Report.pdf');
    const job = await q(
      `SELECT 1 FROM scheduled_jobs WHERE kind = 'chat_push' AND payload->>'messageId' = $1`, [sent.doc],
    );
    expect(job.rows).toHaveLength(1);
  });

  it('the file URL downloads under its name for the chat, 404 for anyone else', async () => {
    const m = await messageAs(bina, sent.doc);
    const url = await as(bina).get(`/media/${m.media.id}/url`).expect(200);
    expect(url.body).toMatchObject({ fileName: 'Report.pdf', mime: PDF, bytes: 52_000 });
    expect(url.body.url).toContain('name=Report.pdf');
    await as(dev).get(`/media/${m.media.id}/url`).expect(404);
  });

  it('the Docs tab lists it and counts it; it is never in Media Hub', async () => {
    const docs = await as(bina).get(`/chats/${direct}/media?type=docs`).expect(200);
    expect(docs.body.items).toEqual([
      expect.objectContaining({
        messageId: sent.doc, fileName: 'Report.pdf', mimeType: PDF, sizeBytes: 52_000, caption: 'Q3 numbers',
        senderId: asha.id,
      }),
    ]);
    expect(docs.body.items[0].url).toContain('name=Report.pdf');
    const info = await as(bina).get(`/chats/${direct}/info`).expect(200);
    expect(info.body.counts.docs).toBe(1);

    const hub = await as(asha).get('/media').expect(200);
    const m = await messageAs(asha, sent.doc);
    expect(hub.body.items.map((i: { id: string }) => i.id)).not.toContain(m.media.id);
  });

  it('a photo can be sent "as file", and Office, text, csv and zip files are documents too', async () => {
    for (const [filename, contentType] of [
      ['beach.png', 'image/png'],
      ['plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      ['budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      ['notes.txt', 'text/plain'],
      ['list.csv', 'text/csv'],
      ['photos.zip', 'application/zip'],
    ] as const) {
      const assetId = await upload(asha, { filename, contentType, kind: 'document' });
      const res = await send(asha, { kind: 'document', mediaId: assetId }).expect(201);
      expect(res.body.media).toMatchObject({ type: 'document', fileName: filename, mimeType: contentType });
    }
  });

  it('step 2: "setup.exe" and other programs are 422, whatever type the app claims', async () => {
    for (const [filename, contentType] of [
      ['setup.exe', 'application/x-msdownload'],
      ['setup.exe', PDF],
      ['app.apk', 'application/vnd.android.package-archive'],
      ['run.sh', 'text/plain'],
      ['tool.BAT', 'text/plain'],
      ['index.js', 'text/plain'],
      ['readme.pdf', 'application/javascript'],
    ] as const) {
      const res = await as(asha)
        .post('/uploads', {
          purpose: 'chat', chatId: direct, filename, contentType, bytes: 1000, kind: 'document', clientId: randomUUID(),
        })
        .expect(422);
      expect(res.body.errors[0].field).toBe('filename');
    }
  });

  it('a document over 100 MB, an unlisted type, or a document outside a chat is refused', async () => {
    const start = (body: object) =>
      as(asha).post('/uploads', { purpose: 'chat', chatId: direct, clientId: randomUUID(), kind: 'document', ...body });
    const big = await start({ filename: 'big.pdf', contentType: PDF, bytes: 100 * MB + 1 }).expect(400);
    expect(big.body.errors[0]).toMatchObject({ field: 'bytes', message: 'a document may not exceed 100 MB' });
    await start({ filename: 'x.psd', contentType: 'image/vnd.adobe.photoshop', bytes: 10 }).expect(400);

    const memoryId = await memory(familyVault, asha, 'Not here', 0);
    const res = await as(asha)
      .post('/uploads', {
        purpose: 'memory', memoryId, filename: 'a.pdf', contentType: PDF, bytes: 10, kind: 'document',
        clientId: randomUUID(),
      })
      .expect(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toContain('kind');
  });

  it('a document needs a document upload: a photo upload, no mediaId, or a contact field is 422', async () => {
    const photo = await upload(asha, { filename: 'p.jpg', contentType: 'image/jpeg', kind: 'image' });
    await send(asha, { kind: 'document', mediaId: photo }).expect(422);
    await send(asha, { kind: 'document' }).expect(422);
    const doc = await upload(asha, { filename: 'a.pdf', contentType: PDF, kind: 'document' });
    const res = await send(asha, { kind: 'document', mediaId: doc, location: { lat: 1, lng: 1 } }).expect(422);
    expect(res.body.errors[0].field).toBe('location');
  });

  // ─── audio ──────────────────────────────────────────────────────────────

  it('an audio file is sent with its name and length; the preview is "🎵 <fileName>"', async () => {
    const assetId = await upload(asha, {
      filename: 'Lag Ja Gale.mp3', contentType: 'audio/mpeg', kind: 'audio', bytes: 30 * MB, durationMs: 40 * 60_000,
    });
    const res = await send(asha, { kind: 'audio', mediaId: assetId }).expect(201);
    sent.audio = res.body.id;
    expect(res.body.media).toMatchObject({
      type: 'audio', fileName: 'Lag Ja Gale.mp3', mimeType: 'audio/mpeg', sizeBytes: 30 * MB, durationSeconds: 2400,
    });
    expect(await previewFor(bina)).toBe('🎵 Lag Ja Gale.mp3');

    for (const [filename, contentType] of [['a.wav', 'audio/wav'], ['b.flac', 'audio/flac'], ['c.opus', 'audio/opus']]) {
      const id = await upload(asha, { filename: filename!, contentType: contentType!, kind: 'audio' });
      await send(asha, { kind: 'audio', mediaId: id }).expect(201);
    }
  });

  it('a voice note is still at most 15 minutes and 20 MB, checked when sent as one', async () => {
    const long = await upload(asha, { filename: 'v.m4a', contentType: 'audio/mp4', kind: 'audio', durationMs: 16 * 60_000 });
    const res = await send(asha, { kind: 'voice', mediaId: long }).expect(422);
    expect(res.body.errors[0].message).toBe('a voice note may be at most 15 minutes');

    const heavy = await upload(asha, { filename: 'v.m4a', contentType: 'audio/mp4', kind: 'audio', bytes: 21 * MB });
    await send(asha, { kind: 'voice', mediaId: heavy }).expect(422);

    const fine = await upload(asha, { filename: 'v.m4a', contentType: 'audio/mp4', kind: 'audio', durationMs: 30_000 });
    const ok = await send(asha, { kind: 'voice', mediaId: fine }).expect(201);
    expect(ok.body.media).toMatchObject({ type: 'voice', durationSeconds: 30 });

    const big = await as(asha)
      .post('/uploads', {
        purpose: 'chat', chatId: direct, filename: 'x.mp3', contentType: 'audio/mpeg', bytes: 100 * MB + 1,
        kind: 'audio', clientId: randomUUID(),
      })
      .expect(400);
    expect(big.body.errors[0].message).toBe('an audio file may not exceed 100 MB');
  });

  // ─── contact ────────────────────────────────────────────────────────────

  it('step 3: a MandM user card is filled in by the server, with each reader\'s relation', async () => {
    const b = await phone(bina);
    const res = await send(asha, { kind: 'contact', contact: { userId: carl.id } }).expect(201);
    sent.carl = res.body.id;
    expect(res.body.contact).toMatchObject({ userId: carl.id, name: 'Carl', username: 'carl', relation: 'family' });

    // Bina does not know Carl, but sees the card, and "Request" (none).
    const m = await messageAs(bina, sent.carl);
    expect(m.contact).toMatchObject({ userId: carl.id, name: 'Carl', username: 'carl', relation: 'none' });
    expect(m.text).toBeNull();
    // The live event does not carry Asha's relation to Carl.
    const frame = await b.next((f) => f.type === 'message.new');
    expect((frame.message as { contact: object }).contact).toMatchObject({ userId: carl.id, name: 'Carl', relation: null });

    expect(await previewFor(bina)).toBe('👤 Carl');

    // Bina asks Carl for a chat: now "requested".
    await as(bina).post('/chat-requests', { userId: carl.id }).expect(201);
    expect((await messageAs(bina, sent.carl)).contact.relation).toBe('requested');

    // A card of yourself says self.
    const self = await send(asha, { kind: 'contact', contact: { userId: bina.id } }).expect(201);
    expect((await messageAs(bina, self.body.id)).contact.relation).toBe('self');
  });

  it('step 3: a phone-book contact is stored as given; the preview names it', async () => {
    const res = await send(asha, {
      kind: 'contact',
      contact: { name: '  Plumber Raju ', phones: ['+919876543210', '+14155550123'], emails: ['Raju@Example.com'] },
    }).expect(201);
    expect(res.body.contact).toEqual({
      userId: null, name: 'Plumber Raju', phones: ['+919876543210', '+14155550123'], emails: ['raju@example.com'],
    });
    expect((await messageAs(bina, res.body.id)).contact.name).toBe('Plumber Raju');
    expect(await previewFor(bina)).toBe('👤 Plumber Raju');
  });

  it('a bad contact is 422: 6 phones, not E.164, no phone or email, a caption, or someone Asha does not know', async () => {
    const phonesList = ['+911111111', '+912222222', '+913333333', '+914444444', '+915555555', '+916666666'];
    const six = await send(asha, { kind: 'contact', contact: { name: 'X', phones: phonesList } }).expect(422);
    expect(six.body.errors[0].field).toMatch(/^contact/);
    await send(asha, { kind: 'contact', contact: { name: 'X', phones: ['98765 43210'] } }).expect(422);
    await send(asha, { kind: 'contact', contact: { name: 'X', emails: ['not-an-email'] } }).expect(422);
    await send(asha, { kind: 'contact', contact: { name: 'X' } }).expect(422);
    await send(asha, { kind: 'contact', contact: { name: '', phones: ['+919876543210'] } }).expect(422);
    await send(asha, { kind: 'contact', contact: { name: 'X'.repeat(101), phones: ['+919876543210'] } }).expect(422);
    await send(asha, { kind: 'contact', contact: { userId: carl.id, name: 'Carl' } }).expect(422);
    await send(asha, { kind: 'contact', contact: { userId: carl.id }, body: 'hi' }).expect(422);
    await send(asha, { kind: 'contact' }).expect(422);

    const stranger = await send(asha, { kind: 'contact', contact: { userId: dev.id } }).expect(422);
    expect(stranger.body.errors[0]).toMatchObject({ field: 'contact.userId' });
  });

  // ─── location ───────────────────────────────────────────────────────────

  it('step 4: a location reaches Bina as sent; the preview is "📍 Location"', async () => {
    const res = await send(asha, {
      kind: 'location', location: { lat: 17.385, lng: 78.4867, name: 'Charminar', address: 'Char Kaman, Hyderabad' },
    }).expect(201);
    sent.place = res.body.id;
    expect(res.body.location).toEqual({ lat: 17.385, lng: 78.4867, name: 'Charminar', address: 'Char Kaman, Hyderabad' });
    expect((await messageAs(bina, sent.place)).location).toEqual(res.body.location);
    expect(await previewFor(bina)).toBe('📍 Location');

    const bare = await send(asha, { kind: 'location', location: { lat: -33.8568, lng: 151.2153 } }).expect(201);
    expect(bare.body.location).toEqual({ lat: -33.8568, lng: 151.2153, name: null, address: null });
  });

  it('step 4: lat 100, lng 181, a long name or a missing point is 422', async () => {
    const bad = await send(asha, { kind: 'location', location: { lat: 100, lng: 78.4867 } }).expect(422);
    expect(bad.body.errors[0].field).toBe('location.lat');
    await send(asha, { kind: 'location', location: { lat: 17, lng: -181 } }).expect(422);
    await send(asha, { kind: 'location', location: { lat: 17, lng: 78, name: 'x'.repeat(101) } }).expect(422);
    await send(asha, { kind: 'location', location: { lat: 17, lng: 78, address: 'x'.repeat(201) } }).expect(422);
    await send(asha, { kind: 'location', location: { lat: '17', lng: 78 } }).expect(422);
    await send(asha, { kind: 'location', location: { lng: 78 } }).expect(422);
    await send(asha, { kind: 'location' }).expect(422);
  });

  it('a retried location (same clientId) is the same message, once', async () => {
    const clientId = randomUUID();
    const body = { clientId, kind: 'location', location: { lat: 1, lng: 2 } };
    const one = await as(asha).post(`/chats/${direct}/messages`, body).expect(201);
    const two = await as(asha).post(`/chats/${direct}/messages`, body).expect(201);
    expect(two.body.id).toBe(one.body.id);
  });

  // ─── memory ─────────────────────────────────────────────────────────────

  it('step 5: a memory Asha can read is shared as a card; Bina opens it through the message', async () => {
    // In the Work vault: Bina is not a member, and still reads it through the chat.
    const memoryId = await memory(workVault, asha, 'Charminar morning');
    const res = await send(asha, { kind: 'memory', memoryId, body: 'Remember this?' }).expect(201);
    sent.memory = res.body.id;
    sent.memoryId = memoryId;
    expect(res.body.memory).toMatchObject({
      memoryId, unavailable: false, title: 'Charminar morning', occurredAt: '2024-01-14T10:00:00.000Z', mediaCount: 2,
    });
    expect(res.body.memory.coverThumbnailUrl).toContain('p0-thumb');

    const m = await messageAs(bina, sent.memory);
    expect(m.memory).toMatchObject({ memoryId, title: 'Charminar morning', mediaCount: 2 });
    expect(m.text).toBe('Remember this?');
    expect(await previewFor(bina)).toBe('✨ Charminar morning');

    const full = await as(bina).get(`/messages/${sent.memory}/memory`).expect(200);
    expect(full.body).toMatchObject({
      memoryId, title: 'Charminar morning', occurredAt: '2024-01-14T10:00:00.000Z',
      text: 'We walked to Charminar.', vaultName: 'Work',
    });
    expect(full.body.media).toHaveLength(2);
    expect(full.body.media[0]).toMatchObject({ kind: 'image' });
    expect(full.body.media[0].thumbnailUrl).toContain('p0-thumb');
    expect(full.body.coverUrl).toContain('/p0');

    // Bina still cannot list the Work vault's memories.
    const list = await as(bina).get(`/vaults/${workVault}/memories`);
    expect(JSON.stringify(list.body)).not.toContain(memoryId);
  });

  it('step 5: Dev (not in the chat) gets 404; a memory Asha cannot read is 404; a bad id is 400', async () => {
    await as(dev).get(`/messages/${sent.memory}/memory`).expect(404);
    await as(bina).get(`/messages/${sent.place}/memory`).expect(404);
    await as(bina).get(`/messages/${randomUUID()}/memory`).expect(404);
    await as(bina).get(`/messages/not-a-uuid/memory`).expect(400);

    const devsMemory = await memory(devVault, dev, 'Private');
    await send(asha, { kind: 'memory', memoryId: devsMemory }).expect(404);
    await send(asha, { kind: 'memory', memoryId: randomUUID() }).expect(404);
    await send(asha, { kind: 'memory' }).expect(422);
    await send(asha, { kind: 'memory', memoryId: sent.memoryId, mediaId: randomUUID() }).expect(422);
  });

  it('step 5: Asha deletes the memory → the card is unavailable and the endpoint 410', async () => {
    await q(`UPDATE memories SET deleted_at = now() WHERE id = $1`, [sent.memoryId]);
    const m = await messageAs(bina, sent.memory);
    expect(m.memory).toEqual({ memoryId: sent.memoryId, unavailable: true });
    const gone = await as(bina).get(`/messages/${sent.memory}/memory`).expect(410);
    expect(gone.body).toMatchObject({ code: 'memory_unavailable' });
    await as(dev).get(`/messages/${sent.memory}/memory`).expect(404);
  });

  it('the sender leaving the vault makes the card unavailable too', async () => {
    const memoryId = await memory(familyVault, bina, 'Diwali');
    const res = await send(bina, { kind: 'memory', memoryId }).expect(201);
    await as(asha).get(`/messages/${res.body.id}/memory`).expect(200);
    await q(`UPDATE vault_members SET revoked_at = now() WHERE vault_id = $1 AND user_id = $2`, [familyVault, bina.id]);
    try {
      expect((await messageAs(asha, res.body.id)).memory).toMatchObject({ unavailable: true });
      await as(asha).get(`/messages/${res.body.id}/memory`).expect(410);
    } finally {
      await q(`UPDATE vault_members SET revoked_at = NULL WHERE vault_id = $1 AND user_id = $2`, [familyVault, bina.id]);
    }
  });

  // ─── reply quotes and delete for everyone ──────────────────────────────

  it('a reply quotes the new kinds by their preview', async () => {
    const res = await send(bina, { kind: 'text', body: 'Got it', replyToId: sent.doc }).expect(201);
    expect(res.body.replyTo).toMatchObject({ id: sent.doc, kind: 'document', preview: '📄 Report.pdf' });
    const toPlace = await send(bina, { kind: 'text', body: 'On my way', replyToId: sent.place }).expect(201);
    expect(toPlace.body.replyTo.preview).toBe('📍 Location');
  });

  it('delete for everyone removes the file and the card', async () => {
    const m = await messageAs(asha, sent.doc);
    await as(asha).del(`/messages/${sent.doc}?for=everyone`).expect(204);
    const doc = await messageAs(bina, sent.doc);
    expect(doc).toMatchObject({ deleted: true, text: null, media: null });
    await as(bina).get(`/media/${m.media.id}/url`).expect(404);
    const docs = await as(bina).get(`/chats/${direct}/media?type=docs`).expect(200);
    expect(docs.body.items.map((i: { messageId: string }) => i.messageId)).not.toContain(sent.doc);

    await as(asha).del(`/messages/${sent.carl}?for=everyone`).expect(204);
    expect((await messageAs(bina, sent.carl)).contact).toBeNull();
    await as(asha).del(`/messages/${sent.place}?for=everyone`).expect(204);
    expect((await messageAs(bina, sent.place)).location).toBeNull();

    const row = await q(`SELECT meta FROM messages WHERE id = $1`, [sent.place]);
    expect(row.rows[0].meta).toBeNull();
  });

  it('delete for everyone on a memory message drops the link: the endpoint is 410', async () => {
    const memoryId = await memory(workVault, asha, 'Office party', 1);
    const res = await send(asha, { kind: 'memory', memoryId }).expect(201);
    await as(bina).get(`/messages/${res.body.id}/memory`).expect(200);
    await as(asha).del(`/messages/${res.body.id}?for=everyone`).expect(204);
    expect((await messageAs(bina, res.body.id)).memory).toBeNull();
    await as(bina).get(`/messages/${res.body.id}/memory`).expect(410);
  });
});
