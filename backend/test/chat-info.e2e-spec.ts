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
import { StorageService } from '../src/storage/storage.service.js';
import { connect, disconnect, resetDatabase, type Harness } from './support/database.js';

/**
 * Backend-41: About, contact info, media/links/docs, search inside a chat and
 * jump to a message.
 *
 *   Asha ── shares a vault ── Ravi    (family; their direct chat is the subject)
 *   Asha ── shares a vault ── Meena   (in the common groups)
 *   Carl                              (in no chat with them: 404 everywhere)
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

describe('Chat info, media, links, search (Backend-41)', () => {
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
    patch: (p: string, body: object) =>
      http().patch(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`).send(body),
    del: (p: string) => http().delete(`/api/v1${p}`).set('Authorization', `Bearer ${u.token}`),
  });
  const ids = (body: { items: { messageId?: string; id?: string }[] }) =>
    body.items.map((i) => i.messageId ?? i.id);

  let asha: User, ravi: User, meena: User, carl: User;
  let direct: string;
  let familyGroup: string;
  let bigGroup: string;
  const sent: Record<string, string> = {};

  async function signUp(email: string, name: string): Promise<User> {
    await q(
      `INSERT INTO email_otps (id, email, code_hash, expires_at)
       VALUES (uuid_generate_v7(), $1, $2, now() + interval '10 minutes')`,
      [email, hashToken(CODE)],
    );
    const res = await http().post('/api/v1/auth/verify').send({ email, code: CODE }).expect(200);
    await q(`UPDATE users SET name = $2 WHERE id = $1`, [res.body.user.id, name]);
    return { token: res.body.accessToken, id: res.body.user.id };
  }

  async function family(owner: User, ...others: User[]) {
    const { rows } = await q(
      `INSERT INTO vaults (id, owner_id, name) VALUES (uuid_generate_v7(), $1, 'Family') RETURNING id`,
      [owner.id],
    );
    await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0].id, owner.id]);
    for (const o of others) {
      await q(`INSERT INTO vault_members (vault_id, user_id, role) VALUES ($1, $2, 'contributor')`, [rows[0].id, o.id]);
    }
  }

  async function text(u: User, chatId: string, body: string) {
    const res = await as(u).post(`/chats/${chatId}/messages`, { clientId: randomUUID(), kind: 'text', body }).expect(201);
    return res.body.id as string;
  }

  /** The real upload flow: POST /uploads (purpose chat), "upload", complete, send. */
  async function photo(u: User, chatId: string, caption?: string, bytes = 2048) {
    const start = await as(u)
      .post('/uploads', {
        purpose: 'chat', chatId, filename: 'p.jpg', contentType: 'image/jpeg',
        bytes, kind: 'image', clientId: randomUUID(),
      })
      .expect(201);
    storage.objects.set(start.body.storageKey, { bytes, contentType: 'image/jpeg' });
    const done = await as(u)
      .post(`/uploads/${start.body.uploadId}/complete`, { kind: 'image', contentType: 'image/jpeg', width: 800, height: 600 })
      .expect(200);
    const res = await as(u)
      .post(`/chats/${chatId}/messages`, {
        clientId: randomUUID(), kind: 'photo', mediaId: done.body.assetId, ...(caption ? { body: caption } : {}),
      })
      .expect(201);
    return res.body.id as string;
  }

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
    await app.getHttpAdapter().getInstance().ready();

    asha = await signUp('asha@example.com', 'Asha');
    ravi = await signUp('ravi@example.com', 'Ravi');
    meena = await signUp('meena@example.com', 'Meena');
    carl = await signUp('carl@example.com', 'Carl');
    await family(asha, ravi, meena);
    await family(carl);

    direct = (await as(asha).post('/chats/direct', { userId: ravi.id }).expect(200)).body.chat.id;
    familyGroup = (await as(asha).post('/chats/groups', { title: 'Family', memberIds: [ravi.id, meena.id] }).expect(201)).body.id;
    bigGroup = (await as(asha).post('/chats/groups', { title: 'Cousins', memberIds: [ravi.id] }).expect(201)).body.id;
    // A group Ravi is not in is not a common group.
    await as(asha).post('/chats/groups', { title: 'Just us', memberIds: [meena.id] }).expect(201);
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await resetDatabase(harness.ownerPool);
    await disconnect(harness);
  });

  // ─── About ──────────────────────────────────────────────────────────────

  it('step 1: PATCH /users/me sets About; GET /users/me returns it with the time it changed', async () => {
    const res = await as(asha).patch('/users/me', { about: "  Don't promise, just prove it " }).expect(200);
    expect(res.body.about).toBe("Don't promise, just prove it");
    expect(new Date(res.body.aboutUpdatedAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
    const me = await as(asha).get('/users/me').expect(200);
    expect(me.body).toMatchObject({ about: "Don't promise, just prove it" });
  });

  it('About: 139 characters (emoji count as one) is fine, 140 is 422; "" and null clear it', async () => {
    await as(ravi).patch('/users/me', { about: '🙂'.repeat(139) }).expect(200);
    const long = await as(ravi).patch('/users/me', { about: 'a'.repeat(140) }).expect(422);
    expect(long.body.errors[0].field).toBe('about');
    await as(ravi).patch('/users/me', { about: 'line\nbreak' }).expect(422);

    expect((await as(ravi).patch('/users/me', { about: '' }).expect(200)).body.about).toBeNull();
    await as(ravi).patch('/users/me', { about: 'Busy' }).expect(200);
    expect((await as(ravi).patch('/users/me', { about: null }).expect(200)).body.about).toBeNull();
  });

  it('saving the same About again does not move aboutUpdatedAt', async () => {
    const before = (await as(asha).get('/users/me')).body.aboutUpdatedAt;
    await new Promise((r) => setTimeout(r, 20));
    const again = await as(asha).patch('/users/me', { about: "Don't promise, just prove it" }).expect(200);
    expect(again.body.aboutUpdatedAt).toBe(before);
  });

  // ─── Content for the lists ──────────────────────────────────────────────

  it('step 3: two photos, a link and some text', async () => {
    sent.p1 = await photo(asha, direct, 'Beach examples');
    sent.p2 = await photo(ravi, direct);
    sent.link = await text(asha, direct, 'see https://example.com/x');
    sent.two = await text(ravi, direct, 'both www.foo.org and https://bar.io/p?q=1.');
    sent.plain = await text(ravi, direct, 'no link, just a.b and 50% off_today');
    sent.hidden = await text(asha, direct, 'https://hidden.example.net secret');
    await as(asha).del(`/messages/${sent.hidden}?for=me`).expect(204);
  });

  // ─── Contact info ───────────────────────────────────────────────────────

  it('step 2: contact info shows the other person, About, relation, counts, media and common groups', async () => {
    const res = await as(ravi).get(`/chats/${direct}/info`).expect(200);
    expect(res.body.user).toMatchObject({
      id: asha.id,
      name: 'Asha',
      username: 'asha',
      about: "Don't promise, just prove it",
      relation: 'family',
      online: false,
      avatarUrl: null,
      avatarFullUrl: null,
      deleted: false,
    });
    expect(res.body.user.aboutUpdatedAt).toEqual(expect.any(String));
    expect(res.body.user).toHaveProperty('lastSeenAt');
    expect(res.body).toMatchObject({
      muted: false,
      mutedUntil: null,
      counts: { media: 2, links: 3, docs: 0 },
      storageBytes: 4096,
      blocked: { byMe: false, byThem: false },
    });
    expect(res.body.latestMedia.map((m: { messageId: string }) => m.messageId)).toEqual([sent.p2, sent.p1]);
    expect(res.body.latestMedia[0]).toEqual({
      messageId: sent.p2, kind: 'photo', thumbnailUrl: expect.stringContaining('https://fake.r2/'),
    });
    expect(res.body.commonGroups.map((g: { id: string }) => g.id).sort()).toEqual([familyGroup, bigGroup].sort());
    expect(res.body.commonGroups.find((g: { id: string }) => g.id === familyGroup)).toMatchObject({
      title: 'Family', memberCount: 3, avatarUrl: null,
    });
  });

  it("counts are the caller's: a link Asha deleted for herself is not in hers", async () => {
    const mine = await as(asha).get(`/chats/${direct}/info`).expect(200);
    expect(mine.body.counts.links).toBe(2);
    expect(mine.body.user.id).toBe(ravi.id);
  });

  it('shows the profile photo, the mute state and the online flag', async () => {
    const { rows } = await q(
      `INSERT INTO media_assets (id, vault_id, owner_id, purpose, kind, mime, bytes, storage_key, thumb_key, checksum_sha256)
       SELECT uuid_generate_v7(), vm.vault_id, $1, 'avatar', 'image', 'image/jpeg', 100,
              'avatar/asha/original', 'avatar/asha/thumb', repeat('a', 64)
         FROM vault_members vm WHERE vm.user_id = $1 LIMIT 1
       RETURNING id`,
      [asha.id],
    );
    await as(asha).patch('/users/me', { avatarMediaId: rows[0].id }).expect(200);
    await as(ravi).patch(`/chats/${direct}/mute`, { until: 'always' }).expect(200);

    const res = await as(ravi).get(`/chats/${direct}/info`).expect(200);
    expect(res.body.user.avatarUrl).toBe('https://fake.r2/avatar/asha/thumb?download=1');
    expect(res.body.user.avatarFullUrl).toBe('https://fake.r2/avatar/asha/original?download=1');
    expect(res.body).toMatchObject({ muted: true, mutedUntil: 'always' });
    await as(ravi).patch(`/chats/${direct}/mute`, { until: null }).expect(200);
  });

  it('a group has no contact info (400); its info stays GET /chats/{id}', async () => {
    await as(asha).get(`/chats/${familyGroup}/info`).expect(400);
  });

  // ─── Media, links, docs ─────────────────────────────────────────────────

  it('media: photos and videos newest first, with what the grid needs', async () => {
    const res = await as(asha).get(`/chats/${direct}/media?type=media`).expect(200);
    expect(ids(res.body)).toEqual([sent.p2, sent.p1]);
    expect(res.body.items[1]).toEqual({
      messageId: sent.p1,
      kind: 'photo',
      url: expect.stringContaining('https://fake.r2/'),
      thumbnailUrl: expect.stringContaining('https://fake.r2/'),
      width: 800,
      height: 600,
      durationSeconds: null,
      createdAt: expect.any(String),
      senderId: asha.id,
    });
    expect(res.body.nextCursor).toBeNull();
  });

  it('media pages with the cursor', async () => {
    const first = await as(asha).get(`/chats/${direct}/media?type=media&limit=1`).expect(200);
    expect(ids(first.body)).toEqual([sent.p2]);
    expect(first.body.nextCursor).toBe(sent.p2);
    const second = await as(asha).get(`/chats/${direct}/media?type=media&limit=1&cursor=${first.body.nextCursor}`).expect(200);
    expect(ids(second.body)).toEqual([sent.p1]);
    expect(second.body.nextCursor).toBeNull();
  });

  it('links: one item per message, with the domain, every URL and the text', async () => {
    const res = await as(ravi).get(`/chats/${direct}/media?type=links`).expect(200);
    expect(ids(res.body)).toEqual([sent.hidden, sent.two, sent.link]);
    expect(res.body.items[2]).toEqual({
      messageId: sent.link,
      url: 'https://example.com/x',
      domain: 'example.com',
      urls: ['https://example.com/x'],
      text: 'see https://example.com/x',
      createdAt: expect.any(String),
      senderId: asha.id,
    });
    expect(res.body.items[1]).toMatchObject({
      url: 'https://www.foo.org',
      domain: 'foo.org',
      urls: ['https://www.foo.org', 'https://bar.io/p?q=1'],
    });
    // Asha deleted one for herself.
    expect(ids((await as(asha).get(`/chats/${direct}/media?type=links`)).body)).toEqual([sent.two, sent.link]);
  });

  it('docs: empty until documents exist (Backend-43)', async () => {
    const res = await as(asha).get(`/chats/${direct}/media?type=docs`).expect(200);
    expect(res.body).toEqual({ items: [], nextCursor: null });
  });

  it('works for groups too, and a bad type is 400', async () => {
    const link = await text(meena, familyGroup, 'menu at https://cafe.example.in/menu');
    const res = await as(ravi).get(`/chats/${familyGroup}/media?type=links`).expect(200);
    expect(ids(res.body)).toEqual([link]);
    await as(ravi).get(`/chats/${familyGroup}/media?type=files`).expect(400);
  });

  it('a member who joined later does not see what was shared before they joined', async () => {
    const early = await text(asha, bigGroup, 'old news https://early.example.com');
    await q(`UPDATE messages SET created_at = now() - interval '1 day' WHERE id = $1`, [early]);
    await q(`UPDATE conversation_members SET joined_at = now() - interval '2 days' WHERE conversation_id = $1 AND user_id = $2`, [bigGroup, asha.id]);
    await q(`UPDATE conversation_members SET joined_at = now() - interval '1 hour' WHERE conversation_id = $1 AND user_id = $2`, [bigGroup, ravi.id]);
    expect(ids((await as(asha).get(`/chats/${bigGroup}/media?type=links`)).body)).toEqual([early]);
    expect(ids((await as(ravi).get(`/chats/${bigGroup}/media?type=links`)).body)).toEqual([]);
  });

  it('step 4: deleting a photo for everyone takes it out of every list and count', async () => {
    await as(asha).del(`/messages/${sent.p1}?for=everyone`).expect(204);
    const res = await as(ravi).get(`/chats/${direct}/info`).expect(200);
    expect(res.body.counts.media).toBe(1);
    expect(res.body.storageBytes).toBe(2048);
    expect(ids((await as(ravi).get(`/chats/${direct}/media?type=media`)).body)).toEqual([sent.p2]);
    expect(ids((await as(ravi).get(`/chats/${direct}/messages/search?q=beach`)).body)).toEqual([]);
  });

  it('deleting a link for everyone clears it from the Links tab', async () => {
    await as(ravi).del(`/messages/${sent.two}?for=everyone`).expect(204);
    const { rows } = await q(`SELECT links FROM messages WHERE id = $1`, [sent.two]);
    expect(rows[0].links).toBeNull();
    expect(ids((await as(ravi).get(`/chats/${direct}/media?type=links`)).body)).toEqual([sent.hidden, sent.link]);
    expect((await as(ravi).get(`/chats/${direct}/info`)).body.counts.links).toBe(2);
  });

  // ─── Search inside a chat ───────────────────────────────────────────────

  it('step 5: search finds text, ignoring case, newest first, with a snippet', async () => {
    const res = await as(asha).get(`/chats/${direct}/messages/search?q=EXAM`).expect(200);
    expect(res.body.items).toEqual([
      { messageId: sent.link, snippet: 'see https://example.com/x', createdAt: expect.any(String), senderId: asha.id },
    ]);
    expect(res.body.nextCursor).toBeNull();
  });

  it('search matches photo captions', async () => {
    const cap = await photo(ravi, direct, 'Sunset at Varkala');
    expect(ids((await as(asha).get(`/chats/${direct}/messages/search?q=varkala`)).body)).toEqual([cap]);
  });

  it('% and _ are matched literally, not as wildcards', async () => {
    expect(ids((await as(asha).get(`/chats/${direct}/messages/search?q=50%25`)).body)).toEqual([sent.plain]);
    expect(ids((await as(asha).get(`/chats/${direct}/messages/search?q=o_f`)).body)).toEqual([]);
    expect(ids((await as(asha).get(`/chats/${direct}/messages/search?q=off_t`)).body)).toEqual([sent.plain]);
  });

  it('search leaves out messages hidden for me', async () => {
    expect(ids((await as(asha).get(`/chats/${direct}/messages/search?q=secret`)).body)).toEqual([]);
    expect(ids((await as(ravi).get(`/chats/${direct}/messages/search?q=secret`)).body)).toEqual([sent.hidden]);
  });

  it('search needs at least 2 characters', async () => {
    await as(asha).get(`/chats/${direct}/messages/search?q=e`).expect(400);
    await as(asha).get(`/chats/${direct}/messages/search?q=%20%20e%20`).expect(400);
  });

  it('the snippet is cut around the match', async () => {
    const long = `${'word '.repeat(60)}the needle is here ${'tail '.repeat(60)}`;
    const id = await text(asha, direct, long);
    const res = await as(asha).get(`/chats/${direct}/messages/search?q=needle`).expect(200);
    expect(res.body.items[0].messageId).toBe(id);
    expect(res.body.items[0].snippet).toMatch(/^….*the needle is here.*…$/);
    expect(res.body.items[0].snippet.length).toBeLessThanOrEqual(122);
  });

  // ─── Jump to a message ──────────────────────────────────────────────────

  it('step 5: around=<id> returns the page with the message in the middle', async () => {
    const all = await as(asha).get(`/chats/${direct}/messages?limit=100`).expect(200);
    const list: string[] = all.body.items.map((m: { id: string }) => m.id);
    const target = sent.link;
    const at = list.indexOf(target);

    const res = await as(asha).get(`/chats/${direct}/messages?around=${target}&limit=3`).expect(200);
    expect(res.body.items.map((m: { id: string }) => m.id)).toEqual(list.slice(at - 1, at + 2));
    expect(res.body).toMatchObject({ hasNewer: true, hasOlder: true, nextCursor: list[at + 1] });

    const wide = await as(asha).get(`/chats/${direct}/messages?around=${target}&limit=50`).expect(200);
    expect(wide.body.items.map((m: { id: string }) => m.id)).toEqual(list);
    expect(wide.body).toMatchObject({ hasNewer: false, hasOlder: false, nextCursor: null });
  });

  it('around: a message deleted for everyone can still be jumped to (it shows as deleted)', async () => {
    const res = await as(asha).get(`/chats/${direct}/messages?around=${sent.p1}&limit=5`).expect(200);
    expect(res.body.items.find((m: { id: string }) => m.id === sent.p1)).toMatchObject({ deleted: true });
  });

  it('around: 404 for a message hidden for me, in another chat, or unknown', async () => {
    await as(asha).get(`/chats/${direct}/messages?around=${sent.hidden}`).expect(404);
    const elsewhere = await text(asha, familyGroup, 'elsewhere');
    await as(asha).get(`/chats/${direct}/messages?around=${elsewhere}`).expect(404);
    await as(asha).get(`/chats/${direct}/messages?around=${randomUUID()}`).expect(404);
    await as(asha).get(`/chats/${direct}/messages?around=${sent.link}&before=${sent.link}`).expect(400);
  });

  // ─── Strangers ──────────────────────────────────────────────────────────

  it('step 6: someone not in the chat gets 404 on info, media, search and around', async () => {
    await as(carl).get(`/chats/${direct}/info`).expect(404);
    await as(carl).get(`/chats/${direct}/media?type=media`).expect(404);
    await as(carl).get(`/chats/${direct}/media?type=links`).expect(404);
    await as(carl).get(`/chats/${direct}/media?type=docs`).expect(404);
    await as(carl).get(`/chats/${direct}/messages/search?q=exam`).expect(404);
    await as(carl).get(`/chats/${direct}/messages?around=${sent.link}`).expect(404);
    await as(carl).get(`/chats/${randomUUID()}/info`).expect(404);
  });

  it("a stranger never sees About: it is not in search or in anyone else's endpoints", async () => {
    const res = await as(carl).get('/users/search?q=asha').expect(200);
    expect(res.body.items[0]).not.toHaveProperty('about');
  });

  // ─── Scale ──────────────────────────────────────────────────────────────

  it('search in a chat with 50,000 messages answers in under 200 ms', async () => {
    const chat = (await as(meena).post('/chats/direct', { userId: asha.id }).expect(200)).body.chat.id as string;
    // Both have been in the chat for days, so every message is in their window.
    await q(`UPDATE conversation_members SET joined_at = now() - interval '2 days' WHERE conversation_id = $1`, [chat]);
    await q(
      `INSERT INTO messages (id, conversation_id, sender_id, kind, body, created_at)
       SELECT uuid_generate_v7(), $1, CASE WHEN g % 2 = 0 THEN $2::uuid ELSE $3::uuid END, 'text',
              CASE WHEN g % 10000 = 0 THEN 'where is the umbrella ' || g
                   ELSE 'message number ' || g || ' about lunch and the weather today' END,
              now() - make_interval(secs => 50001 - g)
         FROM generate_series(1, 50000) g`,
      [chat, asha.id, meena.id],
    );
    await q(`ANALYZE messages`);

    await as(asha).get(`/chats/${chat}/messages/search?q=umbrella`).expect(200); // warm-up
    const runs: number[] = [];
    let res!: request.Response;
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      res = await as(asha).get(`/chats/${chat}/messages/search?q=umbrella`).expect(200);
      runs.push(performance.now() - t);
    }
    expect(res.body.items).toHaveLength(5);
    const best = Math.min(...runs);
    console.info(`search in 50,000 messages: ${runs.map((r) => r.toFixed(1)).join(' / ')} ms`);
    expect(best).toBeLessThan(200);

    // A common word: many hits, still one page and quick.
    const t = performance.now();
    const common = await as(asha).get(`/chats/${chat}/messages/search?q=lunch`).expect(200);
    const commonMs = performance.now() - t;
    console.info(`common word in 50,000 messages: ${commonMs.toFixed(1)} ms`);
    expect(common.body.items).toHaveLength(30);
    expect(common.body.nextCursor).toEqual(expect.any(String));
    expect(commonMs).toBeLessThan(200);
  }, 120_000);
});
