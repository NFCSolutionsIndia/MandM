import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { EventEmitter } from 'node:events';

import { ChatRedis } from './chat-redis.js';

/**
 * What happened in a chat, for whoever is listening (Backend-36).
 *
 * The REST handlers publish here after their transaction commits. Backend-37
 * fans the events out to open WebSockets (through Redis when there is more
 * than one API instance); Backend-38 sends push notifications for new
 * messages. Publishing never fails a request: a lost event is caught up by
 * the app's next GET.
 *
 * `userIds` are the people the event is FOR (the chat's live members); the
 * payload carries nothing a member could not already GET.
 */
export type ChatEvent =
  | { type: 'message.new'; chatId: string; userIds: string[]; senderId: string; message: unknown }
  /** `messageIds` (Backend-44): every message deleted in this chat by one call; `messageId` is the first. */
  | { type: 'message.deleted'; chatId: string; userIds: string[]; messageId: string; messageIds: string[] }
  /** Backend-54: my message's new text, to every member (push is not sent again). */
  | { type: 'message.edited'; chatId: string; userIds: string[]; messageId: string; body: string; editedAt: string }
  /**
   * Backend-54: a message's reactions changed. Published once per member, so
   * `mine` in `reactions` is that member's own.
   */
  | { type: 'message.reaction'; chatId: string; userIds: string[]; messageId: string;
      reactions: { emoji: string; count: number; mine: boolean }[] }
  /** Backend-44: to my own sessions after Clear chat (`deleted`: Delete chat). */
  | { type: 'chat.cleared'; chatId: string; userIds: string[]; clearedAt: string; deleted: boolean }
  | {
      type: 'receipt';
      chatId: string;
      userIds: string[];
      userId: string;
      receipt: 'delivered' | 'read';
      upToMessageId: string;
    }
  | { type: 'chat.updated'; chatId: string; userIds: string[] }
  | { type: 'typing'; chatId: string; userIds: string[]; userId: string; expiresInMs: number }
  | { type: 'presence'; userIds: string[]; userId: string; online: boolean; lastSeenAt: string | null }
  /** Backend-39: to the recipient. The app refreshes Requests and the badge. */
  | {
      type: 'chat_request.created';
      userIds: string[];
      requestId: string;
      kind: 'direct' | 'group';
      fromUserId: string;
      chatId: string | null;
    }
  /**
   * Backend-49: calls. `call.ringing` goes to the people it rings (show the
   * incoming call); the rest go to everyone the call rang and the caller, so
   * every phone (and every device of the one who answered) stops ringing.
   */
  | { type: 'call.ringing'; userIds: string[]; callId: string; chatId: string; callType: 'voice' | 'video';
      call: unknown; caller: { id: string; name: string | null; avatarUrl: string | null } }
  | { type: 'call.accepted'; userIds: string[]; callId: string; chatId: string; userId: string }
  | { type: 'call.declined'; userIds: string[]; callId: string; chatId: string; userId: string }
  | { type: 'call.ended'; userIds: string[]; callId: string; chatId: string; endReason: string | null }
  /** A group call: someone joined, left, or (45 s on) missed it while it went on. */
  | { type: 'call.participant'; userIds: string[]; callId: string; chatId: string; userId: string;
      state: 'joined' | 'left' | 'missed' }
  /**
   * Backend-51: someone I share a chat with has new E2EE keys. firstKeys: they
   * just set up (start sessions); otherwise a new phone or reinstall ("security
   * code changed"; start a new session).
   */
  | { type: 'e2ee.keys_changed'; userIds: string[]; userId: string; firstKeys: boolean; keysChangedAt: string }
  /** Backend-39: to the sender, when the recipient accepts. */
  | {
      type: 'chat_request.accepted';
      userIds: string[];
      requestId: string;
      kind: 'direct' | 'group';
      byUserId: string;
      chatId: string;
    };

export type ChatEventListener = (event: ChatEvent) => void | Promise<void>;

/** The Redis channel every API instance publishes to and listens on. */
export const CHAT_EVENTS_CHANNEL = 'mm:chat-events';

@Injectable()
export class ChatEvents implements OnModuleInit {
  private readonly log = new Logger(ChatEvents.name);
  private readonly emitter = new EventEmitter();

  constructor(private readonly redis: ChatRedis) {
    this.emitter.setMaxListeners(50);
  }

  async onModuleInit() {
    const sub = this.redis.sub;
    if (!sub) return;
    sub.on('message', (channel: string, raw: string) => {
      if (channel !== CHAT_EVENTS_CHANNEL) return;
      let event: ChatEvent;
      try {
        event = JSON.parse(raw) as ChatEvent;
      } catch {
        this.log.warn('ignored a chat event that was not JSON');
        return;
      }
      this.deliver(event);
    });
    try {
      await sub.subscribe(CHAT_EVENTS_CHANNEL);
    } catch (error) {
      // Not fatal: ioredis re-subscribes when the connection comes back.
      this.log.warn(`chat events: subscribe failed: ${(error as Error).message}`);
    }
  }

  /**
   * Fire and forget. Listener errors are logged, never thrown at the caller.
   *
   * With Redis the event goes ONLY through Redis, and this instance hears it
   * back on its own subscription like every other instance — so a socket
   * never gets the same event twice. If Redis refuses the publish, the event
   * is delivered here instead: the sockets on this instance still get it.
   */
  publish(event: ChatEvent): void {
    const pub = this.redis.pub;
    if (!pub) {
      this.deliver(event);
      return;
    }
    pub.publish(CHAT_EVENTS_CHANNEL, JSON.stringify(event)).catch((error: unknown) => {
      this.log.warn(`chat event ${event.type}: redis publish failed (${(error as Error).message}); delivering locally`);
      this.deliver(event);
    });
  }

  subscribe(listener: ChatEventListener): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }

  private deliver(event: ChatEvent): void {
    for (const listener of this.emitter.listeners('event') as ChatEventListener[]) {
      try {
        void Promise.resolve(listener(event)).catch((error: unknown) => this.warn(event, error));
      } catch (error) {
        this.warn(event, error);
      }
    }
  }

  private warn(event: ChatEvent, error: unknown) {
    this.log.warn(`chat event ${event.type} listener failed: ${(error as Error).message}`);
  }
}
