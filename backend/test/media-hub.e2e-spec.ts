import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import { PgDialect } from 'drizzle-orm/pg-core';
import pg from 'pg';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { mediaHubSql } from '../src/archive/media-hub.service.js';
import { hashToken } from '../src/auth/tokens.js';
import { StorageService } from '../src/storage/storage.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * The Media Hub (Backend-34): GET /media and GET /media/summary.
 *
 * Fixtures, for Hub (Asia/Kolkata, the default timezone):
 *
 *   own vault    "Beach day"  p1 photo  captured 2026-03-14 20:00:00.123456Z  ─┐ the same
 *                             v2 video  captured 2026-03-14 20:00:00.123456Z   │ instant,
 *   shared vault "Cousins"    s1 photo  captured 2026-03-14 20:00:00.123456Z  ─┘ to prove ties
 *   own vault    "Birthday"   v1 video  captured 2026-03-12, 12.345 s, poster only
 *                             p2 photo  no captured_at, created 2026-03-10
 *
 * and, never shown: a voice note, a deleted file, a file of a deleted memory,
 * Hub's own avatar, a file in a vault Hub was removed from, and Other's
 * private file.
 */

class FakeStorage {
  get configured() {
    return true;
  }
  async presignDownload(key: string) {
    return { url: `https://fake.r2/${key}?download=1`, expiresInSeconds: 300 };
  }
}

const TIE = '2026-03-14T20:00:00.123456Z';

describe('Media Hub API', () => {
  let app: INestApplication;
  let harness: Harness;

  const CODE = '424242';
  const http = () => request(app.getHttpServer());
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const get = (token: string, path: string) =>
    http().get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`);

  let hub: { token: string; id: string };
  let other: { token: string; id: string };
  const ids: Record<string, string> = {};

  async function signUp(email: string): Promise<{ token: string; id: string }> {
    await q(
      `INSERT INTO email_otps (id, email, code_hash, expires_at)
       VALUES (uuid_generate_v7(), $1, $2, now() + interval '10 minutes')`,
      [email, hashToken(CODE)],
    );
    const res = await http().post('/api/v1/auth/verify').send({ email, code: CODE }).expect(200);
    return { token: res.body.accessToken, id: res.body.user.id };
  }

  async function vault(owner: string, name: string): Promise<string> {
    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, $2) RETURNING id`,
      [owner, name],
    );
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0].id, owner]);
    return rows[0].id;
  }

  async function memory(vaultId: string, author: string, title: string, deleted = false): Promise<string> {
    const { rows } = await q(
      `INSERT INTO memories (id, vault_id, author_id, title, occurred_at, client_id, deleted_at)
       VALUES (uuid_generate_v7(), $1, $2, $3, now(), uuid_generate_v7(), $4) RETURNING id`,
      [vaultId, author, title, deleted ? new Date() : null],
    );
    return rows[0].id;
  }

  async function asset(
    vaultId: string,
    memoryId: string | null,
    owner: string,
    kind: 'image' | 'video' | 'audio',
    f: {
      captured?: string | null;
      created?: string;
      durationMs?: number;
      poster?: boolean;
      thumb?: boolean;
      purpose?: 'memory' | 'avatar';
      deleted?: boolean;
    } = {},
  ): Promise<string> {
    const mime = { image: 'image/jpeg', video: 'video/mp4', audio: 'audio/m4a' }[kind];
    const { rows } = await q(
      `WITH n AS (SELECT uuid_generate_v7() AS id)
       INSERT INTO media_assets
         (id, memory_id, vault_id, owner_id, purpose, kind, mime, bytes, width, height, duration_ms,
          storage_key, thumb_key, poster_key, checksum_sha256, captured_at, created_at, deleted_at)
       SELECT n.id, $1, $2, $3, $4, $5::varchar, $6, 1000,
              CASE WHEN $5::varchar = 'audio' THEN NULL ELSE 1920 END,
              CASE WHEN $5::varchar = 'audio' THEN NULL ELSE 1080 END,
              $7, 'k/' || n.id || '/original',
              CASE WHEN $8 THEN 'k/' || n.id || '/thumb' END,
              CASE WHEN $9 THEN 'k/' || n.id || '/poster' END,
              repeat('a', 64), $10, COALESCE($11::timestamptz, now()), $12
         FROM n
       RETURNING id`,
      [
        memoryId, vaultId, owner, f.purpose ?? 'memory', kind, mime, f.durationMs ?? null,
        f.thumb ?? false, f.poster ?? false, f.captured ?? null, f.created ?? null,
        f.deleted ? new Date() : null,
      ],
    );
    return rows[0].id;
  }

  /** Every page of /media, following nextCursor, as one list of ids. */
  async function walk(token: string, query: string): Promise<{ ids: string[]; pages: number }> {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: request.Response = await get(token, `/media?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`).expect(200);
      seen.push(...res.body.items.map((i: { id: string }) => i.id));
      cursor = res.body.nextCursor;
      pages++;
    } while (cursor && pages < 50);
    return { ids: seen, pages };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    harness = await connect();
    await resetDatabase(harness.ownerPool);

    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue(new FakeStorage())
      .compile();
    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    hub = await signUp('hub@example.com');
    other = await signUp('other@example.com');

    const own = await vault(hub.id, 'Hub family');
    const shared = await vault(other.id, 'Cousins');
    const left = await vault(other.id, 'Old club');
    const theirs = await vault(other.id, 'Other private');
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'contributor')`, [shared, hub.id]);
    await q(
      `INSERT INTO vault_members (vault_id, user_id, role, revoked_at) VALUES ($1, $2, 'contributor', now())`,
      [left, hub.id],
    );

    ids.beach = await memory(own, hub.id, 'Beach day');
    ids.birthday = await memory(own, hub.id, 'Birthday');
    const gone = await memory(own, hub.id, 'Deleted memory', true);
    const cousins = await memory(shared, other.id, 'Cousins reunion');
    const club = await memory(left, other.id, 'Club night');
    const priv = await memory(theirs, other.id, 'Other only');

    ids.p1 = await asset(own, ids.beach, hub.id, 'image', { captured: TIE, thumb: true });
    ids.v2 = await asset(own, ids.beach, hub.id, 'video', { captured: TIE, durationMs: 4000, poster: true });
    ids.s1 = await asset(shared, cousins, other.id, 'image', { captured: TIE });
    ids.v1 = await asset(own, ids.birthday, hub.id, 'video', {
      captured: '2026-03-12T06:00:00Z', durationMs: 12_345, poster: true,
    });
    ids.p2 = await asset(own, ids.birthday, hub.id, 'image', { captured: null, created: '2026-03-10T05:00:00Z' });

    ids.voice = await asset(own, ids.beach, hub.id, 'audio', { durationMs: 3000 });
    ids.trashed = await asset(own, ids.beach, hub.id, 'image', { deleted: true });
    ids.ofDeleted = await asset(own, gone, hub.id, 'image');
    ids.avatar = await asset(own, null, hub.id, 'image', { purpose: 'avatar' });
    Object.assign(ids, { own, shared, theirs, cousins, privMemory: priv });
    ids.club = await asset(left, club, other.id, 'image');
    ids.priv = await asset(theirs, priv, other.id, 'video', { durationMs: 1000 });
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  /** The order the API must return: newest instant first, then id descending. */
  const expected = () => [...[ids.p1, ids.v2, ids.s1].sort().reverse(), ids.v1, ids.p2];

  it('lists photos and videos from own and shared vaults, newest first', async () => {
    const res = await get(hub.token, '/media').expect(200);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(expected());
    expect(res.body.nextCursor).toBeNull();
  });

  it('each item carries what the grid needs', async () => {
    const res = await get(hub.token, '/media').expect(200);
    const byId = Object.fromEntries(res.body.items.map((i: { id: string }) => [i.id, i]));

    expect(byId[ids.p1]).toEqual({
      id: ids.p1,
      type: 'photo',
      // 20:00 UTC on the 14th is 01:30 on the 15th in Kolkata.
      date: '2026-03-15',
      capturedAt: '2026-03-14T20:00:00.123Z',
      createdAt: expect.any(String),
      thumbnailUrl: `https://fake.r2/k/${ids.p1}/thumb?download=1`,
      url: `https://fake.r2/k/${ids.p1}/original?download=1`,
      width: 1920,
      height: 1080,
      durationSeconds: null,
      memory: { id: ids.beach, title: 'Beach day' },
      origin: 'vault',
      capsule: null,
    });
    // A video without a thumbnail shows its poster frame.
    expect(byId[ids.v1]).toMatchObject({
      type: 'video',
      date: '2026-03-12',
      durationSeconds: 12.3,
      thumbnailUrl: `https://fake.r2/k/${ids.v1}/poster?download=1`,
      memory: { id: ids.birthday, title: 'Birthday' },
    });
    // No captured_at: the upload time decides the date. A photo without a
    // thumbnail is its own picture.
    expect(byId[ids.p2]).toMatchObject({
      capturedAt: null,
      createdAt: '2026-03-10T05:00:00.000Z',
      date: '2026-03-10',
      thumbnailUrl: `https://fake.r2/k/${ids.p2}/original?download=1`,
    });
  });

  it('the date follows the user’s timezone', async () => {
    await q(`UPDATE users SET timezone = 'America/New_York' WHERE id = $1`, [hub.id]);
    try {
      const res = await get(hub.token, '/media?type=photo').expect(200);
      const p1 = res.body.items.find((i: { id: string }) => i.id === ids.p1);
      expect(p1.date).toBe('2026-03-14');
    } finally {
      await q(`UPDATE users SET timezone = 'Asia/Kolkata' WHERE id = $1`, [hub.id]);
    }
  });

  it('type=video returns only videos, each with its duration', async () => {
    const res = await get(hub.token, '/media?type=video').expect(200);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([ids.v2, ids.v1]);
    for (const item of res.body.items) {
      expect(item.type).toBe('video');
      expect(item.durationSeconds).toBeGreaterThan(0);
    }
  });

  it('type=photo returns only photos', async () => {
    const res = await get(hub.token, '/media?type=photo').expect(200);
    expect(new Set(res.body.items.map((i: { id: string }) => i.id))).toEqual(new Set([ids.p1, ids.s1, ids.p2]));
    expect(res.body.items.every((i: { type: string }) => i.type === 'photo')).toBe(true);
  });

  it.each([1, 2, 3])('paging with limit=%i returns every item exactly once, ties included', async (limit) => {
    const { ids: seen, pages } = await walk(hub.token, `type=all&limit=${limit}`);
    expect(seen).toEqual(expected());
    // A full last page says so (nextCursor null) rather than costing an empty one.
    expect(pages).toBe(Math.ceil(expected().length / limit));
  });

  it('never shows voice notes, deleted files, files of deleted memories or avatars', async () => {
    const { ids: seen } = await walk(hub.token, 'limit=120');
    for (const hidden of [ids.voice, ids.trashed, ids.ofDeleted, ids.avatar]) {
      expect(seen).not.toContain(hidden);
    }
  });

  it('nothing from a vault the user was removed from, or that is not theirs', async () => {
    const { ids: seen } = await walk(hub.token, 'limit=120');
    expect(seen).not.toContain(ids.club);
    expect(seen).not.toContain(ids.priv);
  });

  it('another user sees their own vaults only: none of Hub’s private files, and not Hub’s avatar', async () => {
    const { ids: seen } = await walk(other.token, 'limit=120');
    expect(new Set(seen)).toEqual(new Set([ids.s1, ids.club, ids.priv]));
  });

  it('a memory deleted later takes its files with it', async () => {
    await q(`UPDATE memories SET deleted_at = now() WHERE id = $1`, [ids.birthday]);
    try {
      const { ids: seen } = await walk(hub.token, 'limit=120');
      expect(seen).not.toContain(ids.v1);
      expect(seen).not.toContain(ids.p2);
      const summary = await get(hub.token, '/media/summary').expect(200);
      expect(summary.body).toEqual({ total: 3, photos: 2, videos: 1 });
    } finally {
      await q(`UPDATE memories SET deleted_at = NULL WHERE id = $1`, [ids.birthday]);
    }
  });

  it('summary counts by the same rules', async () => {
    const res = await get(hub.token, '/media/summary').expect(200);
    expect(res.body).toEqual({ total: 5, photos: 3, videos: 2 });
    const theirs = await get(other.token, '/media/summary').expect(200);
    expect(theirs.body).toEqual({ total: 3, photos: 2, videos: 1 });
  });

  it('refuses a bad type, limit or cursor, and anyone signed out', async () => {
    await get(hub.token, '/media?type=audio').expect(400);
    await get(hub.token, '/media?limit=0').expect(400);
    await get(hub.token, '/media?limit=121').expect(400);
    await get(hub.token, '/media?cursor=not-a-cursor').expect(400);
    await http().get('/api/v1/media').expect(401);
    await http().get('/api/v1/media/summary').expect(401);
  });

  it('defaults to 60 a page', async () => {
    const res = await get(hub.token, '/media').expect(200);
    expect(res.body.items.length).toBeLessThanOrEqual(60);
  });

  // ── Received and Sent (Backend-35) ────────────────────────────────────────
  //
  //   A  Hub → Other    "For Other"      Beach day (p1, v2)        delivered
  //   B  Other → Hub    "For Hub"        Other only (priv + a deleted photo) delivered
  //   E  Other → Hub    "Cousins"        Cousins reunion (s1)      delivered; Hub also sees s1 through the shared vault
  //   C  Other → Hub    "Not yet"        Future (fut)              sealed, not delivered
  //   D  Hub → Other    "Later"          Birthday (v1, p2)         sealed, not delivered

  describe('received and sent through capsules (Backend-35)', () => {
    const cap: Record<string, string> = {};

    async function capsule(
      owner: string,
      vaultId: string,
      title: string,
      memories: string[],
      recipient: string,
      delivered: boolean,
    ): Promise<string> {
      // Contents can only be added while a draft; then it is sealed or delivered.
      const { rows } = await q(
        `INSERT INTO capsules (id, vault_id, owner_id, title, state, unlock_kind, unlock_at, unlock_timezone)
         VALUES (uuid_generate_v7(), $1, $2, $3, 'draft', 'datetime', now() + interval '1 day', 'Asia/Kolkata')
         RETURNING id`,
        [vaultId, owner, title],
      );
      const id = rows[0].id;
      for (const m of memories) {
        await q(`INSERT INTO capsule_memories (capsule_id, memory_id) VALUES ($1, $2)`, [id, m]);
      }
      await q(
        `INSERT INTO capsule_recipients (id, capsule_id, vault_id, name, email, access_token_hash, user_id, delivered_at)
         VALUES (uuid_generate_v7(), $1, $2, 'Recipient', 'r@example.com',
                 md5(random()::text) || md5(random()::text), $3, $4)`,
        [id, vaultId, recipient, delivered ? new Date() : null],
      );
      await q(
        `UPDATE capsules SET state = $2, sealed_at = now(), delivered_at = $3 WHERE id = $1`,
        [id, delivered ? 'delivered' : 'sealed', delivered ? new Date() : null],
      );
      return id;
    }

    const list = async (token: string, query: string) =>
      (await get(token, `/media?${query}`).expect(200)).body.items as {
        id: string; type: string; origin: string; capsule: { id: string; title: string } | null;
        memory: { id: string; title: string };
      }[];

    beforeAll(async () => {
      const future = await memory(ids.theirs, other.id, 'Future');
      ids.fut = await asset(ids.theirs, future, other.id, 'image');
      ids.privTrashed = await asset(ids.theirs, ids.privMemory, other.id, 'image', { deleted: true });

      cap.a = await capsule(hub.id, ids.own, 'For Other', [ids.beach], other.id, true);
      cap.b = await capsule(other.id, ids.theirs, 'For Hub', [ids.privMemory], hub.id, true);
      cap.e = await capsule(other.id, ids.shared, 'Cousins', [ids.cousins], hub.id, true);
      cap.c = await capsule(other.id, ids.theirs, 'Not yet', [future], hub.id, false);
      cap.d = await capsule(hub.id, ids.own, 'Later', [ids.birthday], other.id, false);
    });

    it('received: what arrived in capsules delivered to me, newest first, with the capsule', async () => {
      const items = await list(hub.token, 'source=received');
      // priv was uploaded today; s1 was taken in March.
      expect(items.map((i) => i.id)).toEqual([ids.priv, ids.s1]);
      expect(items.every((i) => i.origin === 'received')).toBe(true);
      expect(items[0].capsule).toEqual({ id: cap.b, title: 'For Hub' });
      expect(items[0].memory).toEqual({ id: ids.privMemory, title: 'Other only' });
      expect(items[1].capsule).toEqual({ id: cap.e, title: 'Cousins' });
    });

    it('received: never a capsule before delivery, nor a deleted file', async () => {
      const seen = (await list(hub.token, 'source=received&limit=120')).map((i) => i.id);
      expect(seen).not.toContain(ids.fut);
      expect(seen).not.toContain(ids.privTrashed);
    });

    it('sent: what I sent in capsules that were delivered, not ones still waiting', async () => {
      const items = await list(hub.token, 'source=sent');
      expect(items.map((i) => i.id)).toEqual([ids.p1, ids.v2].sort().reverse());
      expect(items.every((i) => i.origin === 'vault' && i.capsule?.id === cap.a)).toBe(true);
      expect(items.map((i) => i.id)).not.toContain(ids.v1);
    });

    it('the other side sees the same capsules the other way round', async () => {
      const received = (await list(other.token, 'source=received')).map((i) => i.id);
      expect(new Set(received)).toEqual(new Set([ids.p1, ids.v2]));
      const sent = (await list(other.token, 'source=sent')).map((i) => i.id);
      expect(new Set(sent)).toEqual(new Set([ids.priv, ids.s1]));
    });

    it('all: my vaults plus what I received, each file once', async () => {
      const items = await list(hub.token, 'source=all&limit=120');
      expect(items.map((i) => i.id)).toEqual([ids.priv, ...expected()]);
      // s1 is both in a shared vault and in a received capsule: shown once, as a vault file.
      expect(items.filter((i) => i.id === ids.s1)).toHaveLength(1);
      expect(items.find((i) => i.id === ids.s1)?.origin).toBe('vault');
      // A vault file I sent names the capsule; one I never sent names none.
      expect(items.find((i) => i.id === ids.p1)?.capsule).toEqual({ id: cap.a, title: 'For Other' });
      expect(items.find((i) => i.id === ids.p2)?.capsule).toBeNull();
    });

    it.each(['all', 'received', 'sent'])('source=%s pages one at a time without a repeat', async (source) => {
      const full = (await list(hub.token, `source=${source}&limit=120`)).map((i) => i.id);
      const { ids: walked } = await walk(hub.token, `source=${source}&limit=1`);
      expect(walked).toEqual(full);
    });

    it('type combines with source', async () => {
      expect((await list(hub.token, 'source=received&type=video')).map((i) => i.id)).toEqual([ids.priv]);
      expect((await list(hub.token, 'source=received&type=photo')).map((i) => i.id)).toEqual([ids.s1]);
      expect((await list(hub.token, 'source=sent&type=video')).map((i) => i.id)).toEqual([ids.v2]);
    });

    it('summary per source', async () => {
      const s = async (source: string) => (await get(hub.token, `/media/summary?source=${source}`).expect(200)).body;
      expect(await s('all')).toEqual({ total: 6, photos: 3, videos: 3 });
      expect(await s('received')).toEqual({ total: 2, photos: 1, videos: 1 });
      expect(await s('sent')).toEqual({ total: 2, photos: 1, videos: 1 });
      await get(hub.token, '/media/summary?source=mine').expect(400);
      await get(hub.token, '/media?source=mine').expect(400);
    });

    it('a stranger receives nothing', async () => {
      const stranger = await signUp('stranger@example.com');
      expect(await list(stranger.token, 'source=received')).toEqual([]);
      expect(await list(stranger.token, 'source=sent')).toEqual([]);
    });
  });

  // ── Scale ─────────────────────────────────────────────────────────────────

  describe('at scale: 10,000 media assets', () => {
    let big: { token: string; id: string };

    beforeAll(async () => {
      big = await signUp('big@example.com');
      const bv = await vault(big.id, 'Big');
      await q(
        `INSERT INTO memories (id, vault_id, author_id, title, occurred_at, client_id)
         SELECT uuid_generate_v7(), $1, $2, 'Memory ' || g,
                timestamptz '2015-01-01' + make_interval(days => g), uuid_generate_v7()
           FROM generate_series(1, 2000) g`,
        [bv, big.id],
      );
      await q(
        `WITH ms AS (
           SELECT id, row_number() OVER (ORDER BY id) - 1 AS n FROM memories WHERE vault_id = $1
         )
         INSERT INTO media_assets
           (id, memory_id, vault_id, owner_id, kind, mime, bytes, width, height, duration_ms,
            storage_key, checksum_sha256, captured_at)
         SELECT uuid_generate_v7(), ms.id, $1, $2,
                CASE WHEN g % 5 = 0 THEN 'video' ELSE 'image' END,
                CASE WHEN g % 5 = 0 THEN 'video/mp4' ELSE 'image/jpeg' END,
                1000, 1920, 1080, CASE WHEN g % 5 = 0 THEN 8000 END,
                'big/' || g, repeat('a', 64),
                -- pairs share an instant, as burst shots do
                timestamptz '2015-01-01' + make_interval(mins => (g / 2) * 2)
           FROM generate_series(1, 10000) g
           JOIN ms ON ms.n = g % 2000`,
        [bv, big.id],
      );
      await q(`ANALYZE media_assets; ANALYZE memories; ANALYZE vault_members; ANALYZE users`);
    }, 120_000);

    it('60 items in under 300 ms', async () => {
      await get(big.token, '/media?limit=60').expect(200); // warm
      const started = performance.now();
      const res = await get(big.token, '/media?limit=60').expect(200);
      const ms = Math.round(performance.now() - started);
      console.info(`media hub, first page of 10,000: ${ms} ms`);
      expect(res.body.items).toHaveLength(60);
      expect(ms).toBeLessThan(300);

      const next = await get(big.token, `/media?limit=60&cursor=${encodeURIComponent(res.body.nextCursor)}`).expect(200);
      expect(next.body.items).toHaveLength(60);
      const first = new Set(res.body.items.map((i: { id: string }) => i.id));
      expect(next.body.items.some((i: { id: string }) => first.has(i.id))).toBe(false);
    });

    it('the summary of 10,000 is quick too', async () => {
      await get(big.token, '/media/summary').expect(200);
      const started = performance.now();
      const res = await get(big.token, '/media/summary').expect(200);
      expect(performance.now() - started).toBeLessThan(300);
      expect(res.body).toEqual({ total: 10_000, photos: 8000, videos: 2000 });
    });

    it('EXPLAIN ANALYZE of the page query, printed for the record', async () => {
      const { sql: text, params } = new PgDialect().sqlToQuery(mediaHubSql(['image', 'video'], 61));
      const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.user_id', $1, true), set_config('jit', 'off', true)`, [big.id]);
        const plan = await client.query(`EXPLAIN (ANALYZE, BUFFERS) ${text}`, params);
        const lines = plan.rows.map((r: { 'QUERY PLAN': string }) => r['QUERY PLAN']).join('\n');
        console.info(`media hub plan:\n${lines}`);
        const exec = Number(/Execution Time: ([\d.]+) ms/.exec(lines)?.[1]);
        expect(exec).toBeLessThan(300);
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
    });
  });
});
