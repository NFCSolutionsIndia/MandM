import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DbService, type Tx } from '../db/db.service.js';
import { StorageService } from '../storage/storage.service.js';
import type { ChatMediaDto, ChatSearchDto } from './chats.dto.js';
import { PresenceService } from './presence.service.js';

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);

/** Leaves out what the caller deleted for themselves. */
const NOT_HIDDEN = sql`NOT EXISTS (SELECT 1 FROM message_hidden h
                                    WHERE h.message_id = m.id AND h.user_id = app_current_user())`;

/** Photos and videos in the Media tab; voice notes are not media here (as on WhatsApp). */
const MEDIA_MESSAGES = sql`m.media_id IS NOT NULL AND m.kind IN ('photo', 'video')
                           AND NOT m.deleted_for_everyone`;

const LINK_MESSAGES = sql`m.links IS NOT NULL AND NOT m.deleted_for_everyone`;

/** Documents in the Docs tab (Backend-43). */
const DOC_MESSAGES = sql`m.media_id IS NOT NULL AND m.kind = 'document' AND NOT m.deleted_for_everyone`;

/** How many latest photos/videos the contact info screen shows in its strip. */
const LATEST_MEDIA = 8;

/** Characters of context kept on each side of a search hit. */
const SNIPPET_BEFORE = 40;
const SNIPPET_LENGTH = 120;

type MediaRow = {
  id: string;
  kind: 'photo' | 'video';
  sender_id: string | null;
  created_at: Date | string;
  storage_key: string;
  thumb_key: string | null;
  poster_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
};

/** `www.example.com/x` → `example.com`; null when it does not parse. */
export function linkDomain(link: string): string | null {
  try {
    const url = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`);
    return url.hostname.replace(/^www\./i, '').toLowerCase() || null;
  } catch {
    return null;
  }
}

/** `https://` added to a `www.` link, so the app can open it as it is. */
export function openableLink(link: string): string {
  return /^https?:\/\//i.test(link) ? link : `https://${link}`;
}

/** `%`, `_` and `\` typed by the user match themselves, not anything. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Up to {@link SNIPPET_LENGTH} characters of `body` around the first match of `q`. */
export function snippet(body: string, q: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(q.toLowerCase());
  if (flat.length <= SNIPPET_LENGTH) return flat;
  const start = Math.max(0, Math.min(at < 0 ? 0 : at - SNIPPET_BEFORE, flat.length - SNIPPET_LENGTH));
  const end = Math.min(flat.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}

/**
 * Backend-41: the contact info screen, the "Media, links and docs" screen and
 * search inside a chat.
 *
 * Every read goes through row-level security, as the chat itself does: the
 * caller sees the messages of their window in the chat (0036), minus those
 * they deleted for themselves, minus those deleted for everyone. A chat they
 * were never in is a 404, like one that does not exist.
 */
@Injectable()
export class ChatInfoService {
  private readonly log = new Logger(ChatInfoService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    private readonly presence: PresenceService,
  ) {}

  /** `GET /chats/{id}/info`: direct chats only; a group's info is `GET /chats/{id}`. */
  async info(chatId: string) {
    const data = await this.db.tx(async (tx) => {
      const chat = await tx.execute<{ kind: string; muted_until: Date | string | null }>(sql`
        SELECT c.kind, cm.muted_until
          FROM conversations c
          JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = app_current_user()
         WHERE c.id = ${chatId}
      `);
      if (!chat.rows[0]) throw new NotFoundException();
      if (chat.rows[0].kind !== 'direct') {
        throw new BadRequestException('Contact info is for direct chats; use GET /chats/{id} for a group');
      }

      const contact = await tx.execute<{
        user_id: string; name: string; username: string; avatar_key: string | null;
        avatar_thumb_key: string | null; about: string | null; about_updated_at: Date | string | null;
        last_seen_at: Date | string | null; deleted: boolean; relation: string;
        blocked_by_me: boolean; blocked_by_them: boolean;
      }>(sql`SELECT * FROM app_chat_contact(${chatId}::uuid)`);
      const person = contact.rows[0];
      if (!person) throw new NotFoundException();

      const totals = await tx.execute<{ media: number; links: number; docs: number; bytes: string | number }>(sql`
        SELECT count(*) FILTER (WHERE m.kind IN ('photo', 'video') AND a.id IS NOT NULL)::integer AS media,
               count(*) FILTER (WHERE m.links IS NOT NULL)::integer AS links,
               count(*) FILTER (WHERE m.kind = 'document' AND a.id IS NOT NULL)::integer AS docs,
               COALESCE(sum(a.bytes), 0)::bigint AS bytes
          FROM messages m
          LEFT JOIN media_assets a ON a.id = m.media_id AND a.deleted_at IS NULL
         WHERE m.conversation_id = ${chatId}
           AND (m.media_id IS NOT NULL OR m.links IS NOT NULL)
           AND NOT m.deleted_for_everyone
           AND ${NOT_HIDDEN}
      `);

      const latest = await this.mediaRows(tx, chatId, null, LATEST_MEDIA);

      const groups = await tx.execute<{ id: string; title: string; avatar_key: string | null; member_count: number }>(
        sql`SELECT * FROM app_chat_common_groups(${person.user_id}::uuid)`,
      );

      return { muted: chat.rows[0].muted_until, person, totals: totals.rows[0]!, latest, groups: groups.rows };
    });

    const { person } = data;
    // Someone who blocked me (Backend-42) shows no online, like no photo or About.
    const online = !person.deleted && !person.blocked_by_them
      && (await this.presence.online([person.user_id])).has(person.user_id);
    const until = data.muted ? new Date(data.muted) : null;
    const muted = until !== null && until.getTime() > Date.now();

    return {
      user: {
        id: person.user_id,
        name: person.deleted ? 'Deleted user' : person.name,
        username: person.deleted ? null : person.username,
        /** The small picture (thumbnail when there is one); avatarFullUrl is the original. */
        avatarUrl: await this.sign(person.avatar_thumb_key ?? person.avatar_key),
        avatarFullUrl: await this.sign(person.avatar_key),
        about: person.about,
        aboutUpdatedAt: iso(person.about_updated_at),
        online,
        lastSeenAt: iso(person.last_seen_at),
        relation: person.relation,
        deleted: person.deleted,
      },
      muted,
      mutedUntil: muted ? (until!.getUTCFullYear() >= 9999 ? 'always' : until!.toISOString()) : null,
      counts: {
        media: Number(data.totals.media),
        links: Number(data.totals.links),
        docs: Number(data.totals.docs),
      },
      latestMedia: await Promise.all(
        data.latest.map(async (r) => ({
          messageId: r.id,
          kind: r.kind,
          thumbnailUrl: await this.sign(this.picture(r)),
        })),
      ),
      /** Bytes of the files still in this chat for the caller. */
      storageBytes: Number(data.totals.bytes),
      commonGroups: await Promise.all(
        data.groups.map(async (g) => ({
          id: g.id,
          title: g.title,
          avatarUrl: await this.sign(g.avatar_key),
          memberCount: Number(g.member_count),
        })),
      ),
      /** Backend-42. byMe: "You blocked this contact. Tap to unblock." */
      blocked: { byMe: person.blocked_by_me, byThem: person.blocked_by_them },
    };
  }

  /**
   * Backend-47: `GET /users/{id}/profile`, Info for someone we may never have
   * chatted with (a group co-member). Allowed when we share a live group, a
   * vault or a direct chat, or are connected; anyone else (and yourself) is a
   * 404. Never email or phone. A block either way, or a deleted account: no
   * photo, About or groups, relation "none". With a `directChatId` the app
   * opens `GET /chats/{id}/info` for the full screen.
   */
  async profile(userId: string) {
    const data = await this.db.tx(async (tx) => {
      const result = await tx.execute<{
        id: string; name: string | null; username: string | null; avatar_key: string | null;
        avatar_thumb_key: string | null; about: string | null; deleted: boolean; relation: string;
        direct_chat_id: string | null; blocked_by_me: boolean; blocked_by_them: boolean;
      }>(sql`SELECT * FROM app_user_profile(${userId}::uuid)`);
      const person = result.rows[0];
      if (!person) throw new NotFoundException();
      const hidden = person.deleted || person.blocked_by_me || person.blocked_by_them;
      const groups = hidden
        ? { rows: [] }
        : await tx.execute<{ id: string; title: string; avatar_key: string | null; member_count: number }>(
            sql`SELECT * FROM app_chat_common_groups(${userId}::uuid)`,
          );
      return { person, groups: groups.rows };
    });

    const { person } = data;
    return {
      id: person.id,
      name: person.deleted ? 'Deleted user' : person.name,
      username: person.username,
      /** The small picture (thumbnail when there is one); avatarFullUrl is the original. */
      avatarUrl: await this.sign(person.avatar_thumb_key ?? person.avatar_key),
      avatarFullUrl: await this.sign(person.avatar_key),
      about: person.about,
      /** family | connected | requested | incoming | none */
      relation: person.relation,
      directChatId: person.direct_chat_id,
      deleted: person.deleted,
      groupsInCommon: await Promise.all(
        data.groups.map(async (g) => ({
          id: g.id,
          title: g.title,
          avatarUrl: await this.sign(g.avatar_key),
          memberCount: Number(g.member_count),
        })),
      ),
      blocked: { byMe: person.blocked_by_me, byThem: person.blocked_by_them },
    };
  }

  /** `GET /chats/{id}/media?type=media|links|docs`: newest first, for direct chats and groups. */
  async media(chatId: string, dto: ChatMediaDto) {
    return this.db.tx(async (tx) => {
      await this.assertInChat(tx, chatId);

      if (dto.type === 'docs') {
        const result = await tx.execute<{
          id: string; body: string | null; sender_id: string | null; created_at: Date | string;
          storage_key: string; file_name: string | null; mime: string; bytes: string;
        }>(sql`
          SELECT m.id, m.body, m.sender_id, m.created_at, a.storage_key, a.file_name, a.mime, a.bytes
            FROM messages m
            JOIN media_assets a ON a.id = m.media_id AND a.deleted_at IS NULL
           WHERE m.conversation_id = ${chatId}
             AND ${DOC_MESSAGES}
             ${dto.cursor ? sql`AND m.id < ${dto.cursor}::uuid` : sql``}
             AND ${NOT_HIDDEN}
           ORDER BY m.id DESC
           LIMIT ${dto.limit + 1}
        `);
        const page = result.rows.slice(0, dto.limit);
        return {
          items: await Promise.all(
            page.map(async (r) => ({
              messageId: r.id,
              url: await this.sign(r.storage_key, r.file_name),
              fileName: r.file_name,
              mimeType: r.mime,
              sizeBytes: Number(r.bytes),
              caption: r.body,
              createdAt: iso(r.created_at),
              senderId: r.sender_id,
            })),
          ),
          nextCursor: result.rows.length > dto.limit ? (page.at(-1)?.id ?? null) : null,
        };
      }

      if (dto.type === 'media') {
        const rows = await this.mediaRows(tx, chatId, dto.cursor ?? null, dto.limit + 1);
        const page = rows.slice(0, dto.limit);
        return {
          items: await Promise.all(
            page.map(async (r) => ({
              messageId: r.id,
              kind: r.kind,
              url: await this.sign(r.storage_key),
              thumbnailUrl: await this.sign(this.picture(r)),
              width: r.width,
              height: r.height,
              durationSeconds: r.duration_ms !== null ? Math.round(Number(r.duration_ms) / 100) / 10 : null,
              createdAt: iso(r.created_at),
              senderId: r.sender_id,
            })),
          ),
          nextCursor: rows.length > dto.limit ? (page.at(-1)?.id ?? null) : null,
        };
      }

      const result = await tx.execute<{
        id: string; body: string; links: string[]; sender_id: string | null; created_at: Date | string;
      }>(sql`
        SELECT m.id, m.body, m.links, m.sender_id, m.created_at
          FROM messages m
         WHERE m.conversation_id = ${chatId}
           AND ${LINK_MESSAGES}
           ${dto.cursor ? sql`AND m.id < ${dto.cursor}::uuid` : sql``}
           AND ${NOT_HIDDEN}
         ORDER BY m.id DESC
         LIMIT ${dto.limit + 1}
      `);
      const page = result.rows.slice(0, dto.limit);
      return {
        items: page.map((r) => {
          const first = r.links[0]!;
          return {
            messageId: r.id,
            url: openableLink(first),
            domain: linkDomain(first),
            /** Every link in the message, when it has more than one. */
            urls: r.links.map(openableLink),
            text: r.body.trim(),
            createdAt: iso(r.created_at),
            senderId: r.sender_id,
          };
        }),
        nextCursor: result.rows.length > dto.limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  /**
   * `GET /chats/{id}/messages/search?q=`: text and captions containing `q`,
   * ignoring case, newest first. Through `app_chat_search()` (0040), which
   * applies the caller's window once instead of per row.
   */
  async search(chatId: string, dto: ChatSearchDto) {
    return this.db.tx(async (tx) => {
      await this.assertInChat(tx, chatId);
      const result = await tx.execute<{
        id: string; body: string; sender_id: string | null; created_at: Date | string;
      }>(sql`
        SELECT * FROM app_chat_search(${chatId}::uuid, ${likePattern(dto.q)}::text,
                                      ${dto.cursor ?? null}::uuid, ${dto.limit + 1}::integer)
      `);
      const page = result.rows.slice(0, dto.limit);
      return {
        items: page.map((r) => ({
          messageId: r.id,
          snippet: snippet(r.body, dto.q),
          createdAt: iso(r.created_at),
          senderId: r.sender_id,
        })),
        nextCursor: result.rows.length > dto.limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  private async mediaRows(tx: Tx, chatId: string, before: string | null, limit: number): Promise<MediaRow[]> {
    const result = await tx.execute<MediaRow>(sql`
      SELECT m.id, m.kind, m.sender_id, m.created_at, a.storage_key, a.thumb_key, a.poster_key,
             a.width, a.height, a.duration_ms
        FROM messages m
        JOIN media_assets a ON a.id = m.media_id AND a.deleted_at IS NULL
       WHERE m.conversation_id = ${chatId}
         AND ${MEDIA_MESSAGES}
         ${before ? sql`AND m.id < ${before}::uuid` : sql``}
         AND ${NOT_HIDDEN}
       ORDER BY m.id DESC
       LIMIT ${limit}
    `);
    return result.rows;
  }

  /** The picture of a grid cell: the thumbnail, a video's poster, or the photo itself. */
  private picture(r: MediaRow): string | null {
    return r.thumb_key ?? (r.kind === 'video' ? r.poster_key : r.storage_key);
  }

  /** Was or is in the chat (may read it); anyone else gets 404. */
  private async assertInChat(tx: Tx, chatId: string) {
    const r = await tx.execute<{ w: string | null }>(sql`SELECT app_chat_window(${chatId}) AS w`);
    if (!r.rows[0]?.w) throw new NotFoundException();
  }

  /** A missing picture, not a failed screen. */
  private async sign(key: string | null, fileName?: string | null): Promise<string | null> {
    if (!key) return null;
    try {
      return (await this.storage.presignDownload(key, undefined, fileName ?? undefined)).url;
    } catch (error) {
      this.log.warn(`chat URL not signed: ${(error as Error).message}`);
      return null;
    }
  }
}
