import { Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccessToken, RoomServiceClient, WebhookReceiver } from 'livekit-server-sdk';

import type { Env } from '../config/env.schema.js';

/** Backend-48: a room token lives 10 minutes; the app refreshes it with POST /calls/{id}/token. */
export const CALL_TOKEN_TTL_SECONDS = 10 * 60;

/** When LiveKit says a room to close does not exist, ask again after these delays (ms). */
export const CLOSE_ROOM_RETRY_MS = [1_000, 3_000];

/** What LiveKit told us happened (only the fields the call state needs). */
export type LiveKitEvent = {
  event: string;
  room: string | null;
  identity: string | null;
};

/**
 * LiveKit (Backend-48, D-23). The only place that talks to the SDK, so the
 * e2e suite can replace it (LiveKit calls are mocked there).
 *
 * Tokens: one room, one identity (the user id), 10 minutes, publish and
 * subscribe. Room management is best effort: closing a room when a call
 * ends only disconnects the phones sooner; the call has already ended here.
 */
@Injectable()
export class LiveKitService {
  private readonly logger = new Logger(LiveKitService.name);
  private readonly url: string | undefined;
  private readonly key: string | undefined;
  private readonly secret: string | undefined;
  private rooms: RoomServiceClient | null = null;
  private receiver: WebhookReceiver | null = null;

  constructor(config: ConfigService<Env, true>) {
    this.url = config.get('LIVEKIT_URL', { infer: true });
    this.key = config.get('LIVEKIT_API_KEY', { infer: true });
    this.secret = config.get('LIVEKIT_API_SECRET', { infer: true });
  }

  get configured(): boolean {
    return Boolean(this.url && this.key && this.secret);
  }

  /** Where the phones connect (wss://). */
  get serverUrl(): string {
    this.assertConfigured();
    return this.url!;
  }

  /** 503 before anything is written, when this deployment has no LiveKit. */
  assertConfigured(): void {
    if (!this.configured) throw new ServiceUnavailableException('Calls are not available right now');
  }

  async token(room: string, identity: string, name?: string | null): Promise<string> {
    this.assertConfigured();
    const at = new AccessToken(this.key, this.secret, {
      identity,
      name: name ?? undefined,
      ttl: CALL_TOKEN_TTL_SECONDS,
    });
    at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
    return at.toJwt();
  }

  /**
   * The webhook, signature checked: LiveKit signs a JWT (same key and secret)
   * that carries the SHA-256 of the exact body. 401 when it does not match.
   */
  async receive(body: string, authorization: string | undefined): Promise<LiveKitEvent> {
    this.assertConfigured();
    this.receiver ??= new WebhookReceiver(this.key!, this.secret!);
    try {
      const e = await this.receiver.receive(body, authorization);
      return { event: e.event, room: e.room?.name ?? null, identity: e.participant?.identity ?? null };
    } catch (error) {
      this.logger.warn(`LiveKit webhook refused: ${(error as Error).message}`);
      throw new UnauthorizedException('Invalid webhook signature');
    }
  }

  /** Disconnect everyone: the call ended. */
  async closeRoom(room: string): Promise<void> {
    if (!this.configured) return;
    if (await this.deleteRoom(room)) return;
    // LiveKit Cloud can answer "room does not exist" for a live room right
    // after someone was removed from it (seen in the live test, 2 of 3 runs);
    // a moment later the same call works. Try again in the background, so a
    // hang-up is never slower; if the room really never existed (nobody
    // joined), the retries find nothing and say so once.
    void (async () => {
      for (const delay of CLOSE_ROOM_RETRY_MS) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (await this.deleteRoom(room, true)) return;
      }
      this.logger.log(`room ${room} not closed: LiveKit has no such room`);
    })();
  }

  /** True when the room is gone (closed now); false when LiveKit said it does not exist. */
  private async deleteRoom(room: string, retry = false): Promise<boolean> {
    try {
      await this.roomService().deleteRoom(room);
      if (retry) this.logger.log(`room ${room} closed on a retry`);
      return true;
    } catch (error) {
      const message = (error as Error).message;
      if (/does not exist|not found/i.test(message)) return false;
      this.logger.warn(`room ${room} not closed: ${message}`);
      return true;
    }
  }

  /** Take one person out of a group call they left. */
  async removeParticipant(room: string, identity: string): Promise<void> {
    if (!this.configured) return;
    await this.roomService()
      .removeParticipant(room, identity)
      .catch((error: Error) => this.logger.warn(`${identity} not removed from ${room}: ${error.message}`));
  }

  private roomService(): RoomServiceClient {
    // The server API speaks HTTPS on the same host the phones reach over wss.
    this.rooms ??= new RoomServiceClient(this.url!.replace(/^ws/, 'http'), this.key, this.secret);
    return this.rooms;
  }
}
