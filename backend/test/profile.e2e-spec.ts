import type { INestApplication } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { hashToken } from '../src/auth/tokens.js';
import { StorageService } from '../src/storage/storage.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-40: PATCH /users/me — name, profile photo, time zone, language.
 *
 * Fixtures: Ria and Sam, each with an own vault. Ria has a profile photo
 * (purpose avatar), a memory photo and a deleted avatar; Sam has an avatar of
 * his own. Only Ria's live avatar may become Ria's profile photo.
 */

class FakeStorage {
  get configured() {
    return true;
  }
  async presignDownload(key: string) {
    return { url: `https://fake.r2/${key}?download=1`, expiresInSeconds: 300 };
  }
}

describe('Update profile (Backend-40)', () => {
  let app: INestApplication;
  let harness: Harness;

  const CODE = '424242';
  const http = () => request(app.getHttpServer());
  const q = (text: string, params: unknown[] = []) => harness.ownerPool.query(text, params);
  const me = (token: string) => http().get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);
  const patch = (token: string, body: unknown) =>
    http().patch('/api/v1/users/me').set('Authorization', `Bearer ${token}`).send(body as object);

  let ria: { token: string; id: string };
  let sam: { token: string; id: string };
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

  async function vault(owner: string): Promise<string> {
    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, 'Home') RETURNING id`,
      [owner],
    );
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0].id, owner]);
    return rows[0].id;
  }

  async function photo(vaultId: string, owner: string, purpose: 'avatar' | 'memory', deleted = false) {
    let memoryId: string | null = null;
    if (purpose === 'memory') {
      const m = await q(
        `INSERT INTO memories (id, vault_id, author_id, title, occurred_at, client_id)
         VALUES (uuid_generate_v7(), $1, $2, 'Picnic', now(), uuid_generate_v7()) RETURNING id`,
        [vaultId, owner],
      );
      memoryId = m.rows[0].id;
    }
    const { rows } = await q(
      `WITH n AS (SELECT uuid_generate_v7() AS id)
       INSERT INTO media_assets
         (id, memory_id, vault_id, owner_id, purpose, kind, mime, bytes, width, height,
          storage_key, checksum_sha256, deleted_at)
       SELECT n.id, $1, $2, $3, $4, 'image', 'image/jpeg', 1000, 512, 512,
              'k/' || n.id || '/original', repeat('a', 64), $5
         FROM n
       RETURNING id`,
      [memoryId, vaultId, owner, purpose, deleted ? new Date() : null],
    );
    return rows[0].id as string;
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

    ria = await signUp('ria@example.com');
    sam = await signUp('sam@example.com');
    const riaVault = await vault(ria.id);
    const samVault = await vault(sam.id);

    ids.avatar = await photo(riaVault, ria.id, 'avatar');
    ids.memoryPhoto = await photo(riaVault, ria.id, 'memory');
    ids.deletedAvatar = await photo(riaVault, ria.id, 'avatar', true);
    ids.samAvatar = await photo(samVault, sam.id, 'avatar');
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  it('GET /users/me now includes locale', async () => {
    const res = await me(ria.token).expect(200);
    expect(res.body).toMatchObject({ name: 'ria', timezone: 'Asia/Kolkata', locale: 'en-IN', avatarUrl: null });
  });

  it('changes the name, trimmed and with repeated spaces collapsed, and answers like GET /users/me', async () => {
    const res = await patch(ria.token, { name: '  Ria   Sharma ' }).expect(200);
    expect(res.body.name).toBe('Ria Sharma');
    expect(res.body).toHaveProperty('username');
    expect(res.body).toHaveProperty('usernameChangeableAt');
    expect((await me(ria.token)).body.name).toBe('Ria Sharma');
  });

  it('only the fields sent change', async () => {
    const res = await patch(ria.token, { locale: 'hi-IN' }).expect(200);
    expect(res.body).toMatchObject({ name: 'Ria Sharma', locale: 'hi-IN', timezone: 'Asia/Kolkata' });
  });

  it('sets and removes the profile photo', async () => {
    const set = await patch(ria.token, { avatarMediaId: ids.avatar }).expect(200);
    expect(set.body.avatarUrl).toBe(`https://fake.r2/k/${ids.avatar}/original?download=1`);

    const cleared = await patch(ria.token, { avatarMediaId: null }).expect(200);
    expect(cleared.body.avatarUrl).toBeNull();

    await patch(ria.token, { avatarMediaId: ids.avatar }).expect(200);
  });

  it.each([
    ['a memory photo', 'memoryPhoto'],
    ['a deleted avatar', 'deletedAvatar'],
    ["someone else's avatar", 'samAvatar'],
  ])('refuses %s as the profile photo (422), and keeps the old one', async (_label, key) => {
    const res = await patch(ria.token, { avatarMediaId: ids[key] }).expect(422);
    expect(res.body.errors).toEqual([{ field: 'avatarMediaId', message: 'is not a profile photo you uploaded' }]);
    expect((await me(ria.token)).body.avatarUrl).toContain(ids.avatar);
  });

  it('refuses an unknown photo id and a malformed one', async () => {
    await patch(ria.token, { avatarMediaId: '00000000-0000-7000-8000-000000000000' }).expect(422);
    await patch(ria.token, { avatarMediaId: 'abc' }).expect(422);
  });

  it('accepts an IANA time zone', async () => {
    const res = await patch(ria.token, { timezone: 'America/New_York' }).expect(200);
    expect(res.body.timezone).toBe('America/New_York');
  });

  it.each(['IST', '+05:30', 'Asia/Atlantis', '', 'asia/kolkata'])('refuses the time zone %j', async (timezone) => {
    const res = await patch(ria.token, { timezone }).expect(422);
    expect(res.body.errors[0].field).toBe('timezone');
    expect((await me(ria.token)).body.timezone).toBe('America/New_York');
  });

  it.each(['english', 'EN', 'en_IN', 'en-'])('refuses the language tag %j', async (locale) => {
    await patch(ria.token, { locale }).expect(422);
  });

  it.each([
    ['an empty body', {}],
    ['a blank name', { name: '   ' }],
    ['a name with a newline', { name: 'Ria\nSharma' }],
    ['a 201-character name', { name: 'a'.repeat(201) }],
    ['email', { email: 'new@example.com' }],
    ['plan', { plan: 'premium' }],
    ['username (it has its own route)', { username: 'ria.s' }],
  ])('refuses %s (422)', async (_label, body) => {
    await patch(ria.token, body).expect(422);
  });

  it('nothing refused above changed the row', async () => {
    const { rows } = await q(`SELECT email::text, plan, username::text FROM users WHERE id = $1`, [ria.id]);
    expect(rows[0]).toEqual({ email: 'ria@example.com', plan: 'free', username: 'ria' });
  });

  it('needs a session', async () => {
    await http().patch('/api/v1/users/me').send({ name: 'X' }).expect(401);
  });

  it("changes only the caller's own row", async () => {
    const { rows } = await q(`SELECT name, avatar_media_id FROM users WHERE id = $1`, [sam.id]);
    expect(rows[0]).toEqual({ name: 'sam', avatar_media_id: null });
  });

  it('other people see the new name and photo (search)', async () => {
    const res = await http()
      .get('/api/v1/users/search?q=ria')
      .set('Authorization', `Bearer ${sam.token}`)
      .expect(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({
        name: 'Ria Sharma',
        avatarUrl: `https://fake.r2/k/${ids.avatar}/original?download=1`,
      }),
    ]);
  });

  it('every real change is audit-logged with old and new values; a no-op is not', async () => {
    const before = await q(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'user.profile_updated'`);
    await patch(ria.token, { name: 'Ria Sharma', locale: 'hi-IN' }).expect(200);
    const after = await q(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'user.profile_updated'`);
    expect(after.rows[0].n).toBe(before.rows[0].n);

    const { rows } = await q(
      `SELECT actor_id, metadata FROM audit_logs
        WHERE action = 'user.profile_updated' AND resource_id = $1 ORDER BY created_at`,
      [ria.id],
    );
    expect(rows.every((r) => r.actor_id === ria.id)).toBe(true);
    expect(rows[0].metadata).toEqual({ name: { old: 'ria', new: 'Ria Sharma' } });
    expect(rows[1].metadata).toEqual({ locale: { old: 'en-IN', new: 'hi-IN' } });
    expect(rows.at(-1)!.metadata).toEqual({ timezone: { old: 'Asia/Kolkata', new: 'America/New_York' } });
  });
});
