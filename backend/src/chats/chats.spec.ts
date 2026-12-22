import { describe, expect, it, vi } from 'vitest';

import { isExecutableUpload } from '../archive/archive.dto.js';
import type { DbService } from '../db/db.service.js';
import { contentDisposition } from '../storage/storage.service.js';
import { chatPushMessage, chatRequestPushMessage } from '../worker/chat-push.handler.js';
import { CHAT_EVENTS_CHANNEL, ChatEvents, type ChatEvent } from './chat-events.js';
import { likePattern, linkDomain, openableLink, snippet } from './chat-info.service.js';
import type { ChatRedis } from './chat-redis.js';
import { callDuration, DELETED_TEXT, previewText, systemText, type NameOf } from './chat-text.js';
import {
  chatMediaSchema,
  chatSearchSchema,
  createGroupSchema,
  deleteChatSchema,
  deleteManySchema,
  listMessagesSchema,
  muteSchema,
  openDirectSchema,
  sendMessageSchema,
  userSearchSchema,
} from './chats.dto.js';
import { RateLimiter } from './rate-limiter.js';
import { PresenceService } from './presence.service.js';

const ME = '00000000-0000-7000-8000-000000000001';
const ASHA = '00000000-0000-7000-8000-000000000002';
const RAVI = '00000000-0000-7000-8000-000000000003';
const CHAT = '00000000-0000-7000-8000-0000000000c1';

const names: Record<string, string> = { [ASHA]: 'Asha', [RAVI]: 'Ravi' };
const nameOf: NameOf = (id, subject) =>
  id === ME ? (subject ? 'You' : 'you') : (id && names[id]) || (subject ? 'Someone' : 'someone');

describe('chat text (Backend-36)', () => {
  it('describes system messages from the reader’s side', () => {
    expect(systemText({ action: 'created', actorId: ME }, nameOf)).toBe('You created the group');
    expect(systemText({ action: 'added', actorId: ASHA, userIds: [ME, RAVI] }, nameOf)).toBe(
      'Asha added you and Ravi',
    );
    expect(systemText({ action: 'removed', actorId: ASHA, userIds: [RAVI] }, nameOf)).toBe('Asha removed Ravi');
    expect(systemText({ action: 'left', actorId: RAVI }, nameOf)).toBe('Ravi left');
    expect(systemText({ action: 'renamed', actorId: ASHA }, nameOf)).toBe('Asha changed the group name');
    expect(systemText({ action: 'whatever' }, nameOf)).toBe('Group updated');
  });

  it('describes calls from the reader’s side (Backend-48)', () => {
    const call = (status: string, actorId: string, extra: object = {}) =>
      systemText({ action: 'call', actorId, type: 'video', status, ...extra } as never, nameOf);
    expect(call('answered', ASHA, { durationSec: 724 })).toBe('Video call · 12:04');
    expect(call('answered', ME, { durationSec: 3723 })).toBe('Video call · 1:02:03');
    expect(call('missed', ASHA)).toBe('Missed video call');
    expect(call('missed', ME)).toBe('Video call · No answer');
    expect(call('declined', ME)).toBe('Video call · Declined');
    expect(call('declined', ASHA)).toBe('Declined video call');
    expect(call('cancelled', ME)).toBe('Cancelled video call');
    expect(call('cancelled', ASHA)).toBe('Missed video call');
    expect(systemText({ action: 'call', actorId: ASHA, type: 'voice', status: 'missed' }, nameOf)).toBe(
      'Missed voice call',
    );
    expect(callDuration(5)).toBe('0:05');
  });

  it('describes making and dismissing admins (Backend-47)', () => {
    expect(systemText({ action: 'made_admin', actorId: ASHA, userIds: [RAVI] }, nameOf)).toBe('Asha made Ravi an admin');
    expect(systemText({ action: 'made_admin', actorId: ASHA, userIds: [ME] }, nameOf)).toBe('Asha made you an admin');
    expect(systemText({ action: 'dismissed_admin', actorId: ME, userIds: [ASHA] }, nameOf)).toBe(
      'You dismissed Asha as admin',
    );
    expect(systemText({ action: 'dismissed_admin', actorId: RAVI, userIds: [RAVI] }, nameOf)).toBe(
      'Ravi stepped down as admin',
    );
  });

  it('previews text, media, captions and deletions', () => {
    expect(previewText({ kind: 'text', body: '  hi\n\nthere ', deleted: false }, nameOf)).toBe('hi there');
    expect(previewText({ kind: 'photo', body: null, deleted: false }, nameOf)).toBe('📷 Photo');
    expect(previewText({ kind: 'photo', body: 'Goa!', deleted: false }, nameOf)).toBe('📷 Goa!');
    expect(previewText({ kind: 'voice', body: null, deleted: false }, nameOf)).toBe('🎤 Voice message');
    expect(previewText({ kind: 'text', body: 'secret', deleted: true }, nameOf)).toBe(DELETED_TEXT);
    const long = previewText({ kind: 'text', body: 'x'.repeat(500), deleted: false }, nameOf);
    expect(long).toHaveLength(120);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('chat DTOs (Backend-36)', () => {
  it('opens a direct chat by exactly one of userId, email or phone', () => {
    expect(openDirectSchema.safeParse({ userId: ASHA }).success).toBe(true);
    expect(openDirectSchema.safeParse({ phone: '+919876543210' }).success).toBe(true);
    expect(openDirectSchema.safeParse({ phone: '9876543210' }).success).toBe(false);
    expect(openDirectSchema.safeParse({}).success).toBe(false);
    expect(openDirectSchema.safeParse({ userId: ASHA, email: 'a@b.co' }).success).toBe(false);
  });

  it('caps a group at 50 people including the creator', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`);
    expect(createGroupSchema.safeParse({ title: 'Family', memberIds: ids(49) }).success).toBe(true);
    expect(createGroupSchema.safeParse({ title: 'Family', memberIds: ids(50) }).success).toBe(false);
    expect(createGroupSchema.safeParse({ title: '  ', memberIds: ids(1) }).success).toBe(false);
  });

  it('checks a message’s shape by kind', () => {
    const base = { clientId: ME };
    expect(sendMessageSchema.safeParse({ ...base, kind: 'text', body: 'hi' }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ ...base, kind: 'text', body: '   ' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ ...base, kind: 'text', body: 'hi', mediaId: ASHA }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ ...base, kind: 'photo', mediaId: ASHA, body: 'cap' }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ ...base, kind: 'photo' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ ...base, kind: 'voice', mediaId: ASHA, body: 'x' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ ...base, kind: 'system', body: 'x' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ ...base, kind: 'text', body: 'x'.repeat(4001) }).success).toBe(false);
  });

  it('takes mute until a time, always, or null; history before or after but not both', () => {
    expect(muteSchema.safeParse({ until: 'always' }).success).toBe(true);
    expect(muteSchema.safeParse({ until: null }).success).toBe(true);
    expect(muteSchema.safeParse({ until: '2027-01-01T00:00:00Z' }).success).toBe(true);
    expect(muteSchema.safeParse({ until: 'tomorrow' }).success).toBe(false);
    expect(listMessagesSchema.safeParse({ before: ME, after: ASHA }).success).toBe(false);
    expect(listMessagesSchema.parse({}).limit).toBe(50);
  });
});

describe('chat push copy (Backend-38)', () => {
  const row = {
    id: ME,
    conversation_id: CHAT,
    kind: 'text',
    body: 'Dinner at 8?',
    meta: null,
    sender_id: ASHA,
    sender_name: 'Asha',
    deleted_for_everyone: false,
    created_at: new Date(),
    chat_kind: 'direct' as const,
    chat_title: null,
  };

  it('titles a direct message with the sender and a group message with both', () => {
    expect(chatPushMessage(row)).toEqual({
      title: 'Asha',
      body: 'Dinner at 8?',
      link: `mm://chats/${CHAT}`,
      collapseKey: `chat-${CHAT}`,
    });
    expect(chatPushMessage({ ...row, chat_kind: 'group', chat_title: 'Family' }).title).toBe('Asha @ Family');
    expect(chatPushMessage({ ...row, kind: 'video', body: null }).body).toBe('🎥 Video');
  });
});

describe('chat events (Backend-37)', () => {
  const event: ChatEvent = { type: 'chat.updated', chatId: CHAT, userIds: [ME] };

  it('delivers in-process when there is no Redis', () => {
    const events = new ChatEvents({ pub: null, sub: null } as unknown as ChatRedis);
    const heard: ChatEvent[] = [];
    const off = events.subscribe((e) => void heard.push(e));
    events.publish(event);
    off();
    events.publish(event);
    expect(heard).toEqual([event]);
  });

  it('with Redis, delivers only what comes back from the channel — never twice', async () => {
    let onMessage: (channel: string, raw: string) => void = () => {};
    const pub = { publish: vi.fn(async () => 1) };
    const sub = {
      on: vi.fn((_: string, fn: typeof onMessage) => (onMessage = fn)),
      subscribe: vi.fn(async () => 1),
    };
    const events = new ChatEvents({ pub, sub } as unknown as ChatRedis);
    await events.onModuleInit();
    const heard: ChatEvent[] = [];
    events.subscribe((e) => void heard.push(e));

    events.publish(event);
    expect(pub.publish).toHaveBeenCalledWith(CHAT_EVENTS_CHANNEL, JSON.stringify(event));
    expect(heard).toEqual([]);

    onMessage(CHAT_EVENTS_CHANNEL, JSON.stringify(event));
    onMessage('some-other-channel', JSON.stringify(event));
    onMessage(CHAT_EVENTS_CHANNEL, 'not json');
    expect(heard).toEqual([event]);
  });

  it('falls back to local delivery when Redis refuses the publish', async () => {
    const pub = { publish: vi.fn(async () => Promise.reject(new Error('down'))) };
    const events = new ChatEvents({ pub, sub: null } as unknown as ChatRedis);
    const heard: ChatEvent[] = [];
    events.subscribe((e) => void heard.push(e));
    events.publish(event);
    await vi.waitFor(() => expect(heard).toEqual([event]));
  });

  it('a failing listener does not stop the others', () => {
    const events = new ChatEvents({ pub: null, sub: null } as unknown as ChatRedis);
    const heard: string[] = [];
    events.subscribe(() => {
      throw new Error('boom');
    });
    events.subscribe(() => void heard.push('second'));
    events.publish(event);
    expect(heard).toEqual(['second']);
  });
});

describe('presence without Redis (Backend-37)', () => {
  function setup() {
    const published: ChatEvent[] = [];
    const events = { publish: (e: ChatEvent) => published.push(e) } as unknown as ChatEvents;
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ at: '2026-12-11T10:00:00.000Z' }] })
      .mockResolvedValueOnce({ rows: [{ user_id: ASHA }] })
      .mockResolvedValueOnce({ rows: [{ at: '2026-12-11T10:05:00.000Z' }] })
      .mockResolvedValueOnce({ rows: [{ user_id: ASHA }] });
    const db = { txAs: async (_: string, fn: (tx: unknown) => unknown) => fn({ execute }) } as unknown as DbService;
    const presence = new PresenceService(db, { pub: null, instanceId: 'a' } as unknown as ChatRedis, events);
    return { presence, published };
  }

  it('is online while any socket is open, and announces each change once', async () => {
    const { presence, published } = setup();
    await presence.connected(ME);
    await presence.connected(ME); // second phone
    expect([...(await presence.online([ME, RAVI]))]).toEqual([ME]);

    await presence.disconnected(ME);
    expect((await presence.online([ME])).has(ME)).toBe(true);
    await presence.disconnected(ME);
    expect((await presence.online([ME])).has(ME)).toBe(false);

    expect(published).toEqual([
      { type: 'presence', userIds: [ASHA], userId: ME, online: true, lastSeenAt: null },
      { type: 'presence', userIds: [ASHA], userId: ME, online: false, lastSeenAt: '2026-12-11T10:05:00.000Z' },
    ]);
    presence.onModuleDestroy();
  });
});

describe('chat requests (Backend-39)', () => {
  it('words the new system messages', () => {
    expect(systemText({ action: 'joined', actorId: RAVI }, nameOf)).toBe('Ravi joined');
    expect(systemText({ action: 'accepted', actorId: ME }, nameOf)).toBe('You accepted the chat request');
  });

  it('searches by at least two characters, ignoring a leading @ and case', () => {
    expect(userSearchSchema.parse({ q: '  @Asha_K ' })).toMatchObject({ q: 'asha_k', limit: 20 });
    expect(userSearchSchema.safeParse({ q: '@a' }).success).toBe(false);
    expect(userSearchSchema.safeParse({ q: 'ab', limit: 51 }).success).toBe(false);
  });

  const req = {
    kind: 'direct' as const,
    status: 'open',
    hidden_by_recipient: false,
    from_name: 'Asha',
    to_name: 'Ravi',
    chat_title: null,
    chat_id: null,
  };

  it('pushes a new request to the recipient, unless they deleted it', () => {
    expect(chatRequestPushMessage(req, 'created')).toEqual({
      title: 'Asha wants to chat',
      body: 'Accept to start chatting',
      link: 'mm://chat-requests',
      collapseKey: 'chat-requests',
    });
    expect(chatRequestPushMessage({ ...req, hidden_by_recipient: true }, 'created')).toBeNull();
    expect(chatRequestPushMessage({ ...req, status: 'cancelled' }, 'created')).toBeNull();
    expect(
      chatRequestPushMessage({ ...req, kind: 'group', chat_title: 'Cousins', chat_id: CHAT }, 'created')?.title,
    ).toBe('Asha invited you to Cousins');
  });

  it('tells the sender when a direct request is accepted, not for group invites', () => {
    const accepted = { ...req, status: 'accepted', chat_id: CHAT };
    expect(chatRequestPushMessage(accepted, 'accepted')).toMatchObject({
      title: 'Ravi accepted your request',
      link: `mm://chats/${CHAT}`,
    });
    expect(chatRequestPushMessage({ ...accepted, kind: 'group' }, 'accepted')).toBeNull();
  });

  it('rate-limits per key in a window without Redis', async () => {
    const limiter = new RateLimiter({ pub: null } as unknown as ChatRedis);
    const hits = [];
    for (let i = 0; i < 4; i++) hits.push(await limiter.hit('search:me', 3, 60));
    expect(hits).toEqual([true, true, true, false]);
    expect(await limiter.hit('search:other', 3, 60)).toBe(true);
  });
});

describe('Backend-41 helpers', () => {
  it('linkDomain: host without www, lower-case; null when it does not parse', () => {
    expect(linkDomain('https://Example.com/x')).toBe('example.com');
    expect(linkDomain('www.foo.org')).toBe('foo.org');
    expect(linkDomain('http://sub.bar.io:8080/p?q=1')).toBe('sub.bar.io');
    expect(linkDomain('https://')).toBeNull();
  });

  it('openableLink adds https:// to a www. link only', () => {
    expect(openableLink('www.foo.org')).toBe('https://www.foo.org');
    expect(openableLink('http://a.com')).toBe('http://a.com');
  });

  it('likePattern matches % _ and \\ literally', () => {
    expect(likePattern('50%')).toBe('%50\\%%');
    expect(likePattern('a_b')).toBe('%a\\_b%');
    expect(likePattern('c:\\x')).toBe('%c:\\\\x%');
  });

  it('snippet keeps short text whole and cuts long text around the match', () => {
    expect(snippet('  see   https://example.com/x ', 'exam')).toBe('see https://example.com/x');
    const long = `${'a '.repeat(100)}NEEDLE${' b'.repeat(100)}`;
    const cut = snippet(long, 'needle');
    expect(cut.startsWith('…')).toBe(true);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).toContain('NEEDLE');
    expect(cut.length).toBeLessThanOrEqual(122);
  });

  it('chatMediaSchema defaults to media/50 and refuses other types', () => {
    expect(chatMediaSchema.parse({})).toEqual({ type: 'media', limit: 50 });
    expect(chatMediaSchema.safeParse({ type: 'files' }).success).toBe(false);
  });

  it('chatSearchSchema trims and needs 2 characters', () => {
    expect(chatSearchSchema.parse({ q: '  hi ' })).toMatchObject({ q: 'hi', limit: 30 });
    expect(chatSearchSchema.safeParse({ q: ' h ' }).success).toBe(false);
  });

  it('listMessagesSchema allows one of before, after, around', () => {
    const id = ME;
    expect(listMessagesSchema.safeParse({ around: id }).success).toBe(true);
    expect(listMessagesSchema.safeParse({ around: id, after: id }).success).toBe(false);
  });
});

describe('Backend-43: new message kinds', () => {
  const U = '00000000-0000-7000-8000-0000000000aa';
  const base = { kind: 'text', body: null, deleted: false };

  it('previews and pushes each kind by its name', () => {
    expect(previewText({ ...base, kind: 'document', meta: { file: { name: 'Report.pdf' } } }, nameOf)).toBe('📄 Report.pdf');
    expect(previewText({ ...base, kind: 'document', body: 'Q3', meta: { file: { name: 'Report.pdf' } } }, nameOf)).toBe('📄 Report.pdf');
    expect(previewText({ ...base, kind: 'audio', meta: { file: { name: 'song.mp3' } } }, nameOf)).toBe('🎵 song.mp3');
    expect(previewText({ ...base, kind: 'contact', meta: { contact: { name: 'Carl' } } }, nameOf)).toBe('👤 Carl');
    expect(previewText({ ...base, kind: 'location', meta: { location: { lat: 1, lng: 2, name: 'Home' } } }, nameOf)).toBe('📍 Location');
    expect(previewText({ ...base, kind: 'memory', meta: { memory: { memoryId: U, title: 'Diwali' } } }, nameOf)).toBe('✨ Diwali');
    expect(previewText({ ...base, kind: 'memory', meta: { memory: { memoryId: U, title: null } } }, nameOf)).toBe('✨ Memory');
    expect(previewText({ ...base, kind: 'document', meta: null }, nameOf)).toBe('📄 Document');
    expect(previewText({ ...base, kind: 'contact', deleted: true, meta: null }, nameOf)).toBe(DELETED_TEXT);

    const row = {
      id: ME, conversation_id: CHAT, kind: 'document', body: null, meta: { file: { name: 'Report.pdf' } },
      sender_id: ASHA, sender_name: 'Asha', deleted_for_everyone: false, created_at: new Date(),
      chat_kind: 'direct' as const, chat_title: null,
    };
    expect(chatPushMessage(row).body).toBe('📄 Report.pdf');
  });

  it('refuses programs by extension or type', () => {
    for (const name of ['setup.exe', 'app.apk', 'run.sh', 'TOOL.BAT', 'index.js', 'x.msi', 'a.jar', 'b.ps1']) {
      expect(isExecutableUpload(name, 'application/pdf')).toBe(true);
    }
    expect(isExecutableUpload('notes.pdf', 'application/x-msdownload')).toBe(true);
    expect(isExecutableUpload('notes.pdf', 'text/javascript; charset=utf-8')).toBe(true);
    for (const name of ['Report.pdf', 'plan.docx', 'photos.zip', 'README', 'archive.tar.gz', 'exe']) {
      expect(isExecutableUpload(name, 'application/pdf')).toBe(false);
    }
  });

  it('names a download with an ASCII fallback and the exact UTF-8 name', () => {
    expect(contentDisposition('Report.pdf')).toBe(`attachment; filename="Report.pdf"; filename*=UTF-8''Report.pdf`);
    expect(contentDisposition('रिपोर्ट "Q3".pdf')).toBe(
      `attachment; filename="_______ _Q3_.pdf"; filename*=UTF-8''%E0%A4%B0%E0%A4%BF%E0%A4%AA%E0%A5%8B%E0%A4%B0%E0%A5%8D%E0%A4%9F%20%22Q3%22.pdf`,
    );
    expect(contentDisposition("it's (1).txt")).toContain("filename*=UTF-8''it%27s%20%281%29.txt");
  });

  it('send: each kind takes its own field and nothing else', () => {
    const c = { clientId: U };
    const ok = (b: object) => expect(sendMessageSchema.safeParse({ ...c, ...b }).success).toBe(true);
    const bad = (b: object) => expect(sendMessageSchema.safeParse({ ...c, ...b }).success).toBe(false);
    ok({ kind: 'document', mediaId: U, body: 'caption' });
    ok({ kind: 'audio', mediaId: U });
    ok({ kind: 'contact', contact: { userId: U } });
    ok({ kind: 'contact', contact: { name: 'Raju', phones: ['+919876543210'] } });
    ok({ kind: 'contact', contact: { name: 'Raju', emails: ['r@example.com'] } });
    ok({ kind: 'location', location: { lat: -90, lng: 180 } });
    ok({ kind: 'memory', memoryId: U, body: 'look' });
    bad({ kind: 'document' });
    bad({ kind: 'contact', contact: { name: 'Raju' } });
    bad({ kind: 'contact', contact: { name: 'Raju', phones: Array(6).fill('+919876543210') } });
    bad({ kind: 'contact', contact: { name: 'Raju', phones: ['+0123'] } });
    bad({ kind: 'contact', contact: { userId: U }, body: 'x' });
    bad({ kind: 'location', location: { lat: 90.1, lng: 0 } });
    bad({ kind: 'location', location: { lat: 0, lng: 0, extra: 1 } });
    bad({ kind: 'memory', memoryId: U, mediaId: U });
    bad({ kind: 'text', body: 'hi', location: { lat: 0, lng: 0 } });
    bad({ kind: 'photo', mediaId: U, memoryId: U });
  });
});

describe('Backend-44: delete many, delete chat, reply privately', () => {
  const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
  it('takes 1 to 100 ids, for me or everyone, and nothing else', () => {
    const ids = Array.from({ length: 100 }, (_, i) => id(i));
    expect(deleteManySchema.safeParse({ ids, for: 'everyone' }).success).toBe(true);
    expect(deleteManySchema.safeParse({ ids: [...ids, id(100)], for: 'everyone' }).success).toBe(false);
    expect(deleteManySchema.safeParse({ ids: [], for: 'me' }).success).toBe(false);
    expect(deleteManySchema.safeParse({ ids: [id(1)], for: 'all' }).success).toBe(false);
    expect(deleteManySchema.safeParse({ ids: [id(1)], for: 'me', extra: 1 }).success).toBe(false);
  });
  it('deletes a chat for me only', () => {
    expect(deleteChatSchema.parse({})).toEqual({ for: 'me' });
    expect(deleteChatSchema.safeParse({ for: 'everyone' }).success).toBe(false);
  });
  it('replyToChatId needs replyToId', () => {
    const base = { clientId: id(1), kind: 'text', body: 'hi' };
    expect(sendMessageSchema.safeParse({ ...base, replyToId: id(2), replyToChatId: id(3) }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ ...base, replyToChatId: id(3) }).success).toBe(false);
  });
});
