import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { z } from 'zod';

import { hashToken } from '../auth/tokens.js';
import type { Env } from '../config/env.schema.js';
import { ActorContext } from '../db/actor-context.js';
import { DbService } from '../db/db.service.js';
import type { ChatEvent } from './chat-events.js';
import { ChatEvents } from './chat-events.js';
import { ChatsService } from './chats.service.js';
import { PresenceService } from './presence.service.js';

/** Where the apps connect: wss://<api>/api/v1/ws */
export const CHAT_WS_PATH = '/api/v1/ws';

/** Close codes the app acts on. 4401: sign in again (or refresh) and reconnect. */
export const WS_CLOSE = { unauthorized: 4401, tooMany: 4429, going: 1001 } as const;

/** How long a "typing…" lasts on the other phones unless renewed. */
export const TYPING_EXPIRES_MS = 5_000;

const HEARTBEAT_MS = 30_000;
const REVALIDATE_MS = 60_000;
const MAX_FRAME_BYTES = 4 * 1024;
const MAX_SOCKETS_PER_USER = 10;
const TYPING_MIN_GAP_MS = 2_000;

const uuid = z.string().uuid();

/** What an app may send over the socket. Everything else goes through REST. */
const clientFrame = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('typing'), chatId: uuid }),
  z.object({ type: z.literal('delivered'), chatId: uuid, upToMessageId: uuid }),
  z.object({ type: z.literal('read'), chatId: uuid, upToMessageId: uuid }),
]);
type ClientFrame = z.infer<typeof clientFrame>;

interface Client {
  socket: WebSocket;
  userId: string;
  tokenHash: string;
  alive: boolean;
  lastTyping: Map<string, number>;
}

/**
 * Chats in real time (Backend-37).
 *
 * One WebSocket per open app. The server pushes chat events (new message,
 * deletion, receipts, typing, presence, chat changed); the app sends typing
 * and receipts. Sending a message stays a REST call (`POST /chats/{id}/messages`),
 * so it gets the same validation, idempotency and error codes whether the
 * socket is up or not — the socket only makes things arrive sooner.
 *
 * Authenticated once at the handshake, with the same access token as REST
 * (`Authorization: Bearer …`, or `?access_token=…` where a client cannot set
 * headers), and re-checked every minute: a revoked or expired session is
 * closed with 4401.
 *
 * Every event says who it is FOR (`userIds`); this instance sends it to the
 * sockets it holds for those users. With Redis every instance hears every
 * event (see ChatEvents), so it does not matter which one the app reached.
 */
@Injectable()
export class ChatGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ChatGateway.name);
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  private readonly byUser = new Map<string, Set<Client>>();
  private readonly idleDays: number;
  private server: Server | null = null;
  private timers: NodeJS.Timeout[] = [];
  private unsubscribe: (() => void) | null = null;
  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) =>
    void this.upgrade(req, socket, head);

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly db: DbService,
    private readonly events: ChatEvents,
    private readonly presence: PresenceService,
    private readonly chats: ChatsService,
    config: ConfigService<Env, true>,
  ) {
    this.idleDays = config.get('SESSION_IDLE_DAYS', { infer: true });
  }

  onApplicationBootstrap() {
    const adapter = this.adapterHost.httpAdapter;
    if (!adapter) return;
    this.server = adapter.getHttpServer() as Server;
    this.server.on('upgrade', this.onUpgrade);
    this.unsubscribe = this.events.subscribe((event) => this.route(event));
    this.timers = [
      setInterval(() => this.heartbeat(), HEARTBEAT_MS),
      setInterval(() => void this.revalidate(), REVALIDATE_MS),
    ];
    for (const t of this.timers) t.unref();
  }

  onApplicationShutdown() {
    this.server?.off('upgrade', this.onUpgrade);
    this.unsubscribe?.();
    for (const t of this.timers) clearInterval(t);
    for (const client of this.clients()) client.socket.close(WS_CLOSE.going, 'server shutting down');
    this.wss.close();
  }

  /** Open sockets on this instance, for health and tests. */
  get connectionCount(): number {
    let n = 0;
    for (const set of this.byUser.values()) n += set.size;
    return n;
  }

  // ─── Handshake ──────────────────────────────────────────────────────────

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== CHAT_WS_PATH) return; // someone else's upgrade, if anyone's

    const token = bearer(req.headers.authorization) ?? url.searchParams.get('access_token');
    const tokenHash = token ? hashToken(token) : null;
    const userId = tokenHash ? await this.resolve(tokenHash) : null;
    if (!userId || !tokenHash) {
      // Same answer for no token, a bad one and an expired one.
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, userId, tokenHash));
  }

  private accept(socket: WebSocket, userId: string, tokenHash: string) {
    const set = this.byUser.get(userId) ?? new Set<Client>();
    if (set.size >= MAX_SOCKETS_PER_USER) {
      socket.close(WS_CLOSE.tooMany, 'too many connections');
      return;
    }
    const client: Client = { socket, userId, tokenHash, alive: true, lastTyping: new Map() };
    set.add(client);
    this.byUser.set(userId, set);

    socket.on('pong', () => (client.alive = true));
    socket.on('message', (data, isBinary) => void this.receive(client, data, isBinary));
    socket.on('close', () => void this.drop(client));
    socket.on('error', (error) => this.log.debug(`socket error: ${error.message}`));

    this.send(client, { type: 'hello', userId, typingExpiresInMs: TYPING_EXPIRES_MS });
    void this.presence.connected(userId);
  }

  private async drop(client: Client) {
    const set = this.byUser.get(client.userId);
    if (!set?.delete(client)) return;
    if (set.size === 0) this.byUser.delete(client.userId);
    await this.presence.disconnected(client.userId);
  }

  // ─── From the app ───────────────────────────────────────────────────────

  private async receive(client: Client, data: RawData, isBinary: boolean) {
    let frame: ClientFrame;
    try {
      if (isBinary) throw new Error('binary');
      frame = clientFrame.parse(JSON.parse(data.toString()));
    } catch {
      this.send(client, { type: 'error', code: 'bad_frame', message: 'Not a frame this server understands.' });
      return;
    }

    if (frame.type === 'ping') {
      this.send(client, { type: 'pong', at: new Date().toISOString() });
      return;
    }

    try {
      await ActorContext.run(client.userId, async () => {
        if (frame.type === 'typing') return this.typing(client, frame.chatId);
        if (frame.type === 'read') return this.chats.markRead(frame.chatId, frame.upToMessageId);
        return this.chats.markDelivered(frame.chatId, frame.upToMessageId);
      });
    } catch (error) {
      const status = (error as { status?: number }).status;
      this.send(client, {
        type: 'error',
        code: status === 404 ? 'not_found' : status === 400 ? 'invalid' : status === 403 ? 'forbidden' : 'failed',
        for: frame.type,
        chatId: frame.chatId,
      });
      if (!status || status >= 500) this.log.warn(`ws ${frame.type} failed: ${(error as Error).message}`);
    }
  }

  private async typing(client: Client, chatId: string) {
    const now = Date.now();
    if (now - (client.lastTyping.get(chatId) ?? 0) < TYPING_MIN_GAP_MS) return;
    client.lastTyping.set(chatId, now);

    // Read under the caller's own RLS: only members see the member list.
    const members = await this.chats.liveMembers(chatId);
    if (!members.includes(client.userId)) {
      const error = new Error('not a member') as Error & { status: number };
      error.status = 404;
      throw error;
    }
    // Backend-42: no typing either way between blocked people.
    const others = await this.chats.withoutBlocks(members.filter((id) => id !== client.userId));
    if (others.length === 0) return;
    this.events.publish({
      type: 'typing',
      chatId,
      userIds: others,
      userId: client.userId,
      expiresInMs: TYPING_EXPIRES_MS,
    });
  }

  // ─── To the app ─────────────────────────────────────────────────────────

  private route(event: ChatEvent) {
    const { userIds, ...payload } = event;
    const frame = JSON.stringify(payload);
    for (const userId of new Set(userIds)) {
      for (const client of this.byUser.get(userId) ?? []) {
        if (client.socket.readyState === WebSocket.OPEN) client.socket.send(frame);
      }
    }
  }

  private send(client: Client, frame: Record<string, unknown>) {
    if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(frame));
  }

  // ─── Keeping it honest ──────────────────────────────────────────────────

  /** A socket that missed a whole ping interval is a dead phone on a train: drop it. */
  private heartbeat() {
    for (const client of this.clients()) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }

  /** Signed out, revoked, or idle past the limit: the socket goes too. */
  private async revalidate() {
    const hashes = new Map<string, Client[]>();
    for (const client of this.clients()) {
      hashes.set(client.tokenHash, [...(hashes.get(client.tokenHash) ?? []), client]);
    }
    for (const [hash, clients] of hashes) {
      const userId = await this.resolve(hash, true);
      if (userId === undefined) continue; // database trouble: keep the socket, try next time
      for (const client of clients) {
        if (userId !== client.userId) client.socket.close(WS_CLOSE.unauthorized, 'session ended');
      }
    }
  }

  /**
   * The access token's user, or null. With `tolerant`, a database error gives
   * `undefined` instead of null, so an outage does not disconnect everybody.
   */
  private async resolve(tokenHash: string, tolerant = false): Promise<string | null | undefined> {
    try {
      const result = await this.db.raw.execute<{ user_id: string | null }>(
        sql`SELECT app_resolve_session(${tokenHash}, ${this.idleDays}) AS user_id`,
      );
      return result.rows[0]?.user_id ?? null;
    } catch (error) {
      this.log.error(`ws session resolution failed: ${(error as Error).message}`);
      return tolerant ? undefined : null;
    }
  }

  private *clients(): Iterable<Client> {
    for (const set of this.byUser.values()) yield* set;
  }
}

function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  if (!value || scheme?.toLowerCase() !== 'bearer') return null;
  return value.trim() || null;
}
