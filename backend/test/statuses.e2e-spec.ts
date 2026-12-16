import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { DbService } from '../src/db/db.service.js';
import { StorageService } from '../src/storage/storage.service.js';
import { StatusCleanup } from '../src/worker/status-cleanup.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-45: Status — 24-hour photo, video and text updates (D-20 defaults).
 *
 *   Asha ── "Family" vault ── Bina, Carl     (each other's contacts)
 *   Dev                                       (nobody's contact)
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
  statusKey(p: { vaultId: string; userId: string; assetId: string; variant?: string }) {
    return `vault/${p.vaultId}/status/${p.userId}/asset/${p.assetId}/${p.variant ?? 'original'}`;
  }
  assetIdFromKey(key: string) {
    const parts = key.split('/');
    return parts[4] === 'asset' && parts[5] ? parts[5] : null;
  }
  async presignUpload(key: string) {
    return { url: `https://fake.r2/${key}?signature=x`, expiresInSeconds: 86_400 };
  }
  async presignDownload(key: string) {
    return { url: `https://fake.r2/${key}?download=1`, expiresInSeconds: 300 };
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
type Item = { id: string; kind: string; url: string | null; text: string | null };
type Group = { user: { id: string; name: string }; items: Item[]; allViewed: boolean; latestAt: string };
type Feed = { mine: { items: (Item & { viewCount: number })[] }; recent: Group[]; muted: Group[] };

const MB = 1024 * 1024;

describe('Status (Backend-45)', () => {
  let app: INestApplication;
  let harness: Harness;
  let cleanup: StatusCleanup;
  const storage = new FakeStorage();

  const CODE = '424242';
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const http = () => request(app.getHttpServer());
  const as = (u: User) => ({
    get: (p: string) => http().get(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
    post: (p: string, body: object = {}) =>
      http().post(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    put: (p: string, body: object = {}) =>
      http().put(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });

  let asha: User, bina: User, carl: User, dev: User;
  let family: string;
  const posted: Record<string, string> = {};
  const files: Record<string, string> = {};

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

  /** POST /uploads { purpose: "status" } → "upload" → complete. Returns the complete response. */
  async function upload(
    u: User,
    f: { contentType: string; kind: 'image' | 'video'; bytes?: number; durationMs?: number },
  ) {
    const bytes = f.bytes ?? 4096;
    const start = await as(u)
      .post('/uploads', {
        purpose: 'status', filename: f.kind === 'image' ? 'status.jpg' : 'status.mp4',
        contentType: f.contentType, bytes, kind: f.kind, clientId: randomUUID(),
      })
      .expect(201);
    storage.objects.set(start.body.storageKey, { bytes, contentType: f.contentType });
    return as(u).post(`/uploads/${start.body.uploadId}/complete`, {
      kind: f.kind, contentType: f.contentType, width: 1080, height: 1920,
      ...(f.durationMs !== undefined ? { durationMs: f.durationMs } : {}),
    });
  }

  async function photo(u: User): Promise<string> {
    const done = await upload(u, { contentType: 'image/jpeg', kind: 'image' });
    expect(done.status).toBe(200);
    return done.body.assetId as string;
  }

  const post = (u: User, body: object) => as(u).post('/statuses', { clientId: randomUUID(), ...body });
  const feedOf = async (u: User): Promise<Feed> => (await as(u).get('/statuses/feed').expect(200)).body;
  const idsOf = (g: Group | undefined) => (g?.items ?? []).map((i) => i.id);
  const group = (f: Feed, u: User) => f.recent.find((g) => g.user.id === u.id);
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
    await (app as NestFastifyApplication).getHttpAdapter().getInstance().ready();
    cleanup = new StatusCleanup(app.get(DbService), storage as unknown as StorageService);

    asha = await signUp('asha@example.com', 'Asha');
    bina = await signUp('bina@example.com', 'Bina');
    carl = await signUp('carl@example.com', 'Carl');
    dev = await signUp('dev@example.com', 'Dev');
    family = await vault('Family', asha, bina, carl);
    await vault('Dev home', dev);
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── step 1: posting ────────────────────────────────────────────────────

  it('step 1: a photo update is posted for 24 hours and counts against storage while live', async () => {
    const before = await used(asha);
    files.photo = await photo(asha);
    expect(await used(asha)).toBe(before + 4096);

    const clientId = randomUUID();
    const res = await as(asha)
      .post('/statuses', { clientId, kind: 'photo', mediaId: files.photo, caption: '  Sunday lunch  ' })
      .expect(201);
    posted.photo = res.body.id;
    expect(res.body).toMatchObject({
      kind: 'photo', caption: 'Sunday lunch', text: null, background: null, font: null, viewCount: 0,
      width: 1080, height: 1920,
    });
    expect(res.body.url).toContain(`/status/${asha.id}/asset/${files.photo}/`);
    expect(res.body.thumbnailUrl).toBe(res.body.url);
    const hours = (Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt)) / 3_600_000;
    expect(hours).toBe(24);

    // The same clientId again: the same update, not a second one.
    const again = await as(asha)
      .post('/statuses', { clientId, kind: 'photo', mediaId: files.photo, caption: 'Sunday lunch' })
      .expect(201);
    expect(again.body.id).toBe(posted.photo);
    expect((await q(`SELECT count(*)::int AS n FROM statuses WHERE user_id = $1`, [asha.id])).rows[0].n).toBe(1);

    // The audience was fixed at post time: Asha's contacts.
    const aud = await q(`SELECT user_id FROM status_audience WHERE status_id = $1`, [posted.photo]);
    expect(aud.rows.map((r) => r.user_id).sort()).toEqual([bina.id, carl.id].sort());
  });

  it('step 1: a text update gets the default background and font; emoji count as one character', async () => {
    const res = await post(asha, { kind: 'text', text: '  Hello 👋🏽  ' }).expect(201);
    posted.text = res.body.id;
    expect(res.body).toMatchObject({
      kind: 'text', text: 'Hello 👋🏽', background: 'teal', font: 'sans', url: null, thumbnailUrl: null, caption: null,
    });

    // 700 characters of emoji is fine; 701 is not.
    await post(asha, { kind: 'text', text: '😀'.repeat(700), background: 'navy', font: 'serif' }).expect(201);
    const long = await post(asha, { kind: 'text', text: 'a'.repeat(701) }).expect(422);
    expect(long.body.errors).toEqual([expect.objectContaining({ field: 'text' })]);
  });

  it('step 1: a body that does not fit its kind is 422', async () => {
    const own = await photo(asha);
    const cases: [object, string][] = [
      [{ kind: 'text', text: '   ' }, 'text'],
      [{ kind: 'text', text: 'hi', background: 'rainbow' }, 'background'],
      [{ kind: 'text', text: 'hi', font: 'comic' }, 'font'],
      [{ kind: 'text', text: 'hi', mediaId: own }, 'mediaId'],
      [{ kind: 'photo' }, 'mediaId'],
      [{ kind: 'photo', mediaId: own, text: 'x' }, 'text'],
      [{ kind: 'photo', mediaId: own, background: 'teal' }, 'background'],
      [{ kind: 'photo', mediaId: own, caption: 'x'.repeat(701) }, 'caption'],
      [{ kind: 'video', mediaId: own }, 'mediaId'], // a photo posted as a video
      [{ kind: 'photo', mediaId: files.photo }, 'mediaId'], // already posted
    ];
    for (const [body, field] of cases) {
      const res = await post(asha, body);
      expect([res.status, body]).toEqual([422, body]);
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(field);
    }
    // Someone else's upload.
    const binas = await photo(bina);
    await post(asha, { kind: 'photo', mediaId: binas }).expect(422);
    // An unknown field.
    await post(asha, { kind: 'text', text: 'hi', audience: 'all' }).expect(422);
  });

  it('step 1: a video up to 30 s posts; longer is 422 at upload; too large or the wrong type is 400', async () => {
    const long = await upload(asha, { contentType: 'video/mp4', kind: 'video', durationMs: 30_001 });
    expect(long.status).toBe(422);
    const unknown = await upload(asha, { contentType: 'video/mp4', kind: 'video' });
    expect(unknown.status).toBe(422);

    const ok = await upload(asha, { contentType: 'video/mp4', kind: 'video', durationMs: 30_000 });
    expect(ok.status).toBe(200);
    files.video = ok.body.assetId;
    const res = await post(asha, { kind: 'video', mediaId: files.video }).expect(201);
    posted.video = res.body.id;
    expect(res.body).toMatchObject({ kind: 'video', durationSeconds: 30, thumbnailUrl: null });

    // Start-of-upload checks.
    const start = (body: object) =>
      as(asha).post('/uploads', {
        purpose: 'status', filename: 'x', bytes: 1000, clientId: randomUUID(), ...body,
      });
    await start({ kind: 'video', contentType: 'video/mp4', bytes: 64 * MB + 1 }).expect(400);
    await start({ kind: 'image', contentType: 'image/jpeg', bytes: 16 * MB + 1 }).expect(400);
    await start({ kind: 'audio', contentType: 'audio/mpeg' }).expect(400);
    await start({ kind: 'image', contentType: 'image/jpeg', vaultId: family }).expect(400);
  });

  it('step 1: at most 30 updates in 24 hours (429)', async () => {
    await q(
      `INSERT INTO statuses (id, user_id, client_id, kind, text, background, font, expires_at)
       SELECT uuid_generate_v7(), $1, gen_random_uuid(), 'text', 'x', 'teal', 'sans', now() + interval '24 hours'
         FROM generate_series(1, 30)`,
      [dev.id],
    );
    const res = await post(dev, { kind: 'text', text: 'one more' }).expect(429);
    expect(res.body.code).toBe('status_limit');
    await q(`DELETE FROM statuses WHERE user_id = $1`, [dev.id]);
  });

  // ─── step 2: the feed ───────────────────────────────────────────────────

  it("step 2: the feed shows mine, and my contacts' updates grouped by person", async () => {
    const mine = await feedOf(asha);
    expect(mine.mine.items.map((i) => i.id)).toEqual(expect.arrayContaining([posted.photo, posted.text, posted.video]));
    expect(mine.mine.items.every((i) => i.viewCount === 0)).toBe(true);
    expect(mine.recent).toEqual([]);

    const binas = await feedOf(bina);
    const g = group(binas, asha)!;
    expect(g.user).toMatchObject({ id: asha.id, name: 'Asha', avatarUrl: null });
    expect(idsOf(g)).toEqual(expect.arrayContaining([posted.photo, posted.text, posted.video]));
    // Oldest first, the order they are watched in; latestAt is the newest.
    const created = g.items.map((i) => (i as Item & { createdAt: string }).createdAt);
    expect([...created].sort()).toEqual(created);
    expect(g.latestAt).toBe(created[created.length - 1]);
    expect(g).toMatchObject({ allViewed: false });
    expect(g.items.every((i) => (i as Item & { viewed: boolean }).viewed === false)).toBe(true);

    // GET /statuses/users/{id}
    const one = await as(carl).get(`/statuses/users/${asha.id}`).expect(200);
    expect(one.body.items.map((i: Item) => i.id)).toEqual(idsOf(g));
    const own = await as(asha).get(`/statuses/users/${asha.id}`).expect(200);
    expect(own.body.items[0]).toHaveProperty('viewCount', 0);

    // Not a contact: nothing, and 404 for the person and the file.
    expect(group(await feedOf(dev), asha)).toBeUndefined();
    await as(dev).get(`/statuses/users/${asha.id}`).expect(404);
    await as(dev).get(`/media/${files.photo}/url`).expect(404);
    await as(bina).get(`/media/${files.photo}/url`).expect(200);
    // No live updates: 404.
    await as(asha).get(`/statuses/users/${bina.id}`).expect(404);
  });

  it('step 2: newest first, with authors I have muted listed apart', async () => {
    const c = await post(carl, { kind: 'text', text: 'Carl was here' }).expect(201);
    posted.carl = c.body.id;
    const f = await feedOf(bina);
    expect(f.recent.map((g) => g.user.id)).toEqual([carl.id, asha.id]);
    expect(f.muted).toEqual([]);
  });

  it('Status files never show in the Media Hub', async () => {
    const hub = await as(asha).get('/media?type=all').expect(200);
    const ids = hub.body.items.map((i: { id: string }) => i.id);
    expect(ids).not.toContain(files.photo);
    expect(ids).not.toContain(files.video);
  });

  // ─── step 3: privacy ────────────────────────────────────────────────────

  it('step 3: privacy defaults to contacts; only my contacts may be listed (422), at most 500', async () => {
    expect((await as(asha).get('/statuses/privacy').expect(200)).body).toEqual({ mode: 'contacts', userIds: [] });
    const stranger = await as(asha).put('/statuses/privacy', { mode: 'except', userIds: [dev.id] }).expect(422);
    expect(stranger.body.errors[0].field).toBe('userIds');
    await as(asha).put('/statuses/privacy', { mode: 'only', userIds: Array.from({ length: 501 }, randomUUID) })
      .expect(422);
    await as(asha).put('/statuses/privacy', { mode: 'everyone', userIds: [] }).expect(422);
  });

  it('step 3: "except" leaves someone out — they get 404 for the update and its file', async () => {
    const put = await as(bina).put('/statuses/privacy', { mode: 'except', userIds: [asha.id] }).expect(200);
    expect(put.body).toEqual({ mode: 'except', userIds: [asha.id] });
    expect((await as(bina).get('/statuses/privacy').expect(200)).body).toEqual({ mode: 'except', userIds: [asha.id] });

    files.bina = await photo(bina);
    posted.bina = (await post(bina, { kind: 'photo', mediaId: files.bina }).expect(201)).body.id;

    await as(asha).get(`/statuses/users/${bina.id}`).expect(404);
    await as(asha).get(`/media/${files.bina}/url`).expect(404);
    expect(group(await feedOf(asha), bina)).toBeUndefined();
    // Carl was not left out.
    expect(idsOf(group(await feedOf(carl), bina))).toEqual([posted.bina]);
    await as(carl).get(`/media/${files.bina}/url`).expect(200);
  });

  it('step 3: "only" shares with the people listed; the audience of earlier updates does not change', async () => {
    await as(asha).put('/statuses/privacy', { mode: 'only', userIds: [bina.id] }).expect(200);
    posted.onlyBina = (await post(asha, { kind: 'text', text: 'Just for Bina' }).expect(201)).body.id;

    expect(idsOf(group(await feedOf(bina), asha))).toContain(posted.onlyBina);
    const carls = idsOf(group(await feedOf(carl), asha));
    expect(carls).not.toContain(posted.onlyBina);
    expect(carls).toContain(posted.photo); // posted under "contacts"

    // Back to contacts: the list is cleared.
    const back = await as(asha).put('/statuses/privacy', { mode: 'contacts', userIds: [] }).expect(200);
    expect(back.body).toEqual({ mode: 'contacts', userIds: [] });
    expect((await q(`SELECT count(*)::int AS n FROM status_privacy_list WHERE user_id = $1`, [asha.id])).rows[0].n)
      .toBe(0);
  });

  it('a block hides updates both ways', async () => {
    await as(carl).post(`/users/${asha.id}/block`, {}).expect(204);
    expect(group(await feedOf(carl), asha)).toBeUndefined();
    expect(group(await feedOf(asha), carl)).toBeUndefined();
    await as(asha).get(`/statuses/users/${carl.id}`).expect(404);
    await as(carl).get(`/media/${files.photo}/url`).expect(404);
    await as(carl).del(`/users/${asha.id}/block`).expect(204);
    expect(group(await feedOf(carl), asha)).toBeDefined();
  });

  // ─── step 4: mute ───────────────────────────────────────────────────────

  it('step 4: muting moves someone to "muted"; unmuting brings them back', async () => {
    await as(bina).put(`/statuses/mutes/${asha.id}`).expect(204);
    await as(bina).put(`/statuses/mutes/${asha.id}`).expect(204); // again: no change
    let f = await feedOf(bina);
    expect(f.recent.map((g) => g.user.id)).toEqual([carl.id]);
    expect(f.muted.map((g) => g.user.id)).toEqual([asha.id]);

    await as(bina).del(`/statuses/mutes/${asha.id}`).expect(204);
    await as(bina).del(`/statuses/mutes/${asha.id}`).expect(204); // again: still 204
    f = await feedOf(bina);
    expect(f.recent.map((g) => g.user.id).sort()).toEqual([asha.id, carl.id].sort());
    expect(f.muted).toEqual([]);

    await as(bina).put(`/statuses/mutes/${dev.id}`).expect(404);
    await as(bina).put(`/statuses/mutes/${bina.id}`).expect(400);
    await as(bina).put('/statuses/mutes/not-a-uuid').expect(400);
  });

  // ─── step 5: delete and expiry ──────────────────────────────────────────

  it('step 5: the author deletes an update — 204, file removed, storage released; others get 404', async () => {
    const key = (await q(`SELECT storage_key FROM media_assets WHERE id = $1`, [files.video])).rows[0].storage_key;
    expect(storage.objects.has(key)).toBe(true);
    const before = await used(asha);

    await as(bina).del(`/statuses/${posted.video}`).expect(404);
    await as(asha).del(`/statuses/${posted.video}`).expect(204);
    await as(asha).del(`/statuses/${posted.video}`).expect(404);

    expect(storage.objects.has(key)).toBe(false);
    expect(await used(asha)).toBe(before - 4096);
    expect(idsOf(group(await feedOf(bina), asha))).not.toContain(posted.video);
    expect((await feedOf(asha)).mine.items.map((i) => i.id)).not.toContain(posted.video);
    await as(asha).get(`/media/${files.video}/url`).expect(404);

    // A text update has no file.
    const t = await post(asha, { kind: 'text', text: 'brief' }).expect(201);
    await as(asha).del(`/statuses/${t.body.id}`).expect(204);
  });

  it('step 5: after 24 hours an update is gone; the cleanup job removes its file, and the row after 30 days', async () => {
    const key = (await q(`SELECT storage_key FROM media_assets WHERE id = $1`, [files.photo])).rows[0].storage_key;
    // The clock moves forward 25 hours for this update.
    await q(
      `UPDATE statuses SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'
        WHERE id = $1`,
      [posted.photo],
    );

    // Gone from every read at once, before the job runs.
    expect((await feedOf(asha)).mine.items.map((i) => i.id)).not.toContain(posted.photo);
    expect(idsOf(group(await feedOf(bina), asha))).not.toContain(posted.photo);
    const one = await as(bina).get(`/statuses/users/${asha.id}`).expect(200);
    expect(one.body.items.map((i: Item) => i.id)).not.toContain(posted.photo);
    await as(bina).get(`/media/${files.photo}/url`).expect(404);

    // The job: the file goes, and storage is released.
    const before = await used(asha);
    const removed = await cleanup.sweep(new Date());
    expect(removed).toContain(key);
    expect(storage.objects.has(key)).toBe(false);
    expect(await used(asha)).toBe(before - 4096);
    await as(asha).get(`/media/${files.photo}/url`).expect(404);
    // Live updates keep their files.
    const binaKey = (await q(`SELECT storage_key FROM media_assets WHERE id = $1`, [files.bina])).rows[0].storage_key;
    expect(storage.objects.has(binaKey)).toBe(true);
    // Running it again finds nothing more.
    expect(await cleanup.sweep(new Date())).not.toContain(key);

    // The row stays 30 days after expiry, then goes (with its audience).
    expect((await q(`SELECT 1 FROM statuses WHERE id = $1`, [posted.photo])).rowCount).toBe(1);
    await cleanup.sweep(new Date(Date.now() + 31 * 24 * 3_600_000 - 3_600_000));
    expect((await q(`SELECT 1 FROM statuses WHERE id = $1`, [posted.photo])).rowCount).toBe(0);
    expect((await q(`SELECT 1 FROM status_audience WHERE status_id = $1`, [posted.photo])).rowCount).toBe(0);
  });

  it('step 5: an upload never posted is removed after 24 hours', async () => {
    const asset = await photo(carl);
    const key = (await q(`SELECT storage_key FROM media_assets WHERE id = $1`, [asset])).rows[0].storage_key;
    expect(await cleanup.sweep(new Date())).not.toContain(key);
    await q(`UPDATE media_assets SET created_at = now() - interval '25 hours' WHERE id = $1`, [asset]);
    expect(await cleanup.sweep(new Date())).toContain(key);
    expect(storage.objects.has(key)).toBe(false);
  });

  it('the worker sweeps at most every 15 minutes', async () => {
    cleanup.reset();
    const t = Date.now();
    expect(await cleanup.run(t)).toBe(true);
    expect(await cleanup.run(t + 14 * 60_000)).toBe(false);
    expect(await cleanup.run(t + 15 * 60_000)).toBe(true);
  });

  // ─── performance ────────────────────────────────────────────────────────

  it('the feed answers in under 300 ms with 200 contacts posting', async () => {
    const eve = await signUp('eve@example.com', 'Eve');
    const { rows: people } = await q(
      `INSERT INTO users (id, email, name, username)
       SELECT uuid_generate_v7(), 'p' || g || '@example.com', 'Person ' || g, 'person' || g
         FROM generate_series(1, 200) g
       RETURNING id`,
    );
    const crowd = await vault('Crowd', eve);
    await q(
      `INSERT INTO vault_members (vault_id, user_id, role) SELECT $1, unnest($2::uuid[]), 'contributor'`,
      [crowd, people.map((p) => p.id)],
    );
    // Three live updates each, all for Eve.
    await q(
      `WITH s AS (
         INSERT INTO statuses (id, user_id, client_id, kind, text, background, font, created_at, expires_at)
         SELECT uuid_generate_v7(), u, gen_random_uuid(), 'text', 'hello ' || n, 'teal', 'sans',
                now() - make_interval(mins => n), now() + interval '24 hours' - make_interval(mins => n)
           FROM unnest($1::uuid[]) u, generate_series(1, 3) n
         RETURNING id
       )
       INSERT INTO status_audience (status_id, user_id) SELECT id, $2 FROM s`,
      [people.map((p) => p.id), eve.id],
    );
    await q('ANALYZE statuses; ANALYZE status_audience');

    await feedOf(eve); // warm up
    const times: number[] = [];
    let f: Feed | undefined;
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      f = await feedOf(eve);
      times.push(performance.now() - t);
    }
    expect(f!.recent).toHaveLength(200);
    expect(f!.recent.every((g) => g.items.length === 3)).toBe(true);
    expect(Math.min(...times)).toBeLessThan(300);
  });
});
