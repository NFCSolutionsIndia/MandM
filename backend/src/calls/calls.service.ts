import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { decodeCursor, encodeCursor } from '../common/cursor.js';
import { ActorContext } from '../db/actor-context.js';
import { DbService, type Tx } from '../db/db.service.js';
import { ChatEvents, type ChatEvent } from '../chats/chat-events.js';
import { chatErrors } from '../chats/chats.errors.js';
import { ChatsService } from '../chats/chats.service.js';
import { callOutcome, type CallHistoryDto, type StartCallDto } from './calls.dto.js';
import { LiveKitService } from './livekit.service.js';

type CallRow = {
  id: string;
  conversation_id: string;
  type: 'voice' | 'video';
  started_by: string | null;
  status: 'ringing' | 'ongoing' | 'ended';
  end_reason: string | null;
  room_name: string;
  created_at: Date | string;
  answered_at: Date | string | null;
  ended_at: Date | string | null;
};

type ParticipantRow = {
  call_id: string;
  user_id: string;
  state: string;
  joined_at: Date | string | null;
  left_at: Date | string | null;
};

type HistoryRow = CallRow & {
  my_state: string;
  my_joined_at: Date | string | null;
  chat_kind: 'direct' | 'group' | null;
  chat_title: string | null;
};

type WebhookRow = {
  call_id: string;
  chat_id: string;
  changed: boolean;
  ended: boolean;
  end_reason: string | null;
  user_ids: string[] | null;
};

type PresentedCall = Omit<Awaited<ReturnType<CallsService['present']>>, 'chatKind'>;

/** A call.* event before its recipients and ids are filled in. */
type CallEventBody =
  | { type: 'call.accepted' | 'call.declined'; userId: string }
  | { type: 'call.ended'; endReason: string | null }
  | { type: 'call.participant'; userId: string; state: 'joined' | 'left' | 'missed' };

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `{a,b}`: Drizzle would spread a JS array into `($1, $2)`. */
const uuidArray = (ids: readonly string[]) => `{${ids.join(',')}}`;

/** Whole seconds between two times, or null. */
const seconds = (from: Date | string | null, to: Date | string | null) =>
  from && to ? Math.max(0, Math.floor((new Date(to).getTime() - new Date(from).getTime()) / 1000)) : null;

/**
 * Calls (Backend-48, UserStory-21, D-23).
 *
 * The API decides who may call whom and hands out LiveKit tokens; audio and
 * video go between the phones and LiveKit. Every rule lives in the 0046
 * functions (who may call, busy, the cap of 8 on group video, how a call
 * ends and its one chat line); this service checks LiveKit is there, calls
 * them, and signs a token only after one of them has let the caller in.
 *
 * Backend-49: every change goes out over the WebSocket (call.ringing to the
 * people it rings; call.accepted / call.declined / call.ended /
 * call.participant to everyone in the call), so every phone stops ringing
 * the moment someone answers or the caller hangs up. The ringing push for a
 * phone whose app is closed is queued by `app_call_start()` itself and sent
 * by the worker. The chat list is refreshed (chat.updated) when a call line
 * is written.
 */
@Injectable()
export class CallsService {
  private readonly log = new Logger(CallsService.name);

  constructor(
    private readonly db: DbService,
    private readonly chats: ChatsService,
    private readonly events: ChatEvents,
    private readonly livekit: LiveKitService,
  ) {}

  /** `POST /chats/{id}/calls`: a new call (`created`), or the group call already going on. */
  async start(chatId: string, dto: StartCallDto) {
    this.livekit.assertConfigured();
    const started = await chatErrors(() =>
      this.db.tx((tx) =>
        tx.execute<{ call_id: string; is_new: boolean }>(sql`
          SELECT * FROM app_call_start(${chatId}::uuid, ${dto.type})
        `),
      ),
    );
    const row = started.rows[0]!;
    const result = await this.joined(row.call_id);
    if (row.is_new) {
      await this.ring(result.call);
    } else {
      this.tell(result.call, { type: 'call.participant', userId: this.me(), state: 'joined' });
    }
    return { created: row.is_new, ...result };
  }

  /** `POST /calls/{id}/accept` → `{ call, token, url }`. */
  async accept(callId: string) {
    this.livekit.assertConfigured();
    await chatErrors(() =>
      this.db.tx((tx) => tx.execute(sql`SELECT app_call_accept(${callId}::uuid, false)`)),
    );
    const result = await this.joined(callId);
    // Every phone of mine stops ringing; the caller's shows "connecting".
    this.tell(result.call, { type: 'call.accepted', userId: this.me() });
    if (result.chatKind === 'group') {
      this.tell(result.call, { type: 'call.participant', userId: this.me(), state: 'joined' });
    }
    return { call: result.call, token: result.token, url: result.url };
  }

  /** `POST /calls/{id}/token`: a fresh token for someone in the call, or back in after a drop. */
  async token(callId: string) {
    this.livekit.assertConfigured();
    const before = await this.myState(callId);
    await chatErrors(() =>
      this.db.tx((tx) => tx.execute(sql`SELECT app_call_accept(${callId}::uuid, true)`)),
    );
    const { call, token, url } = await this.joined(callId);
    if (before === 'left') this.tell(call, { type: 'call.participant', userId: this.me(), state: 'joined' });
    return { token, url };
  }

  /** `POST /calls/{id}/decline` → 204. A direct call ends as declined. */
  async decline(callId: string) {
    const before = await this.myState(callId);
    const result = await chatErrors(() =>
      this.db.tx((tx) => tx.execute<{ ended: boolean }>(sql`SELECT app_call_decline(${callId}::uuid) AS ended`)),
    );
    // Declining a call that no longer rings for me is a no-op: nothing to tell.
    if (before !== 'ringing') return;
    const call = await this.present(callId);
    this.tell(call, { type: 'call.declined', userId: this.me() });
    if (result.rows[0]?.ended) {
      this.tell(call, { type: 'call.ended', endReason: call.endReason });
      await this.afterEnd(callId);
    }
  }

  /** `POST /calls/{id}/end` → 204. Direct: ends for both. Group: I leave; the last one out ends it. */
  async end(callId: string) {
    const before = await this.myState(callId);
    const result = await chatErrors(() =>
      this.db.tx((tx) => tx.execute<{ ended: boolean }>(sql`SELECT app_call_end(${callId}::uuid) AS ended`)),
    );
    const call = await this.present(callId);
    if (result.rows[0]?.ended) {
      // Cancelled before anyone answered: this is what stops the ringing.
      this.tell(call, { type: 'call.ended', endReason: call.endReason });
      await this.afterEnd(callId);
      return;
    }
    if (before === 'ringing') {
      this.tell(call, { type: 'call.declined', userId: this.me() });
    } else if (before === 'joined') {
      this.tell(call, { type: 'call.participant', userId: this.me(), state: 'left' });
    }
    await this.livekit.removeParticipant(call.roomName, this.me());
  }

  /** `GET /calls?cursor=&limit=`: calls that rang me or that I made, newest first, once they ended. */
  async history(dto: CallHistoryDto) {
    let before: [string, string] | null = null;
    if (dto.cursor) before = decodeCursor(dto.cursor, ['s', 's']) as [string, string];

    const { rows, others } = await this.db.tx(async (tx) => {
      const result = await tx.execute<HistoryRow>(sql`
        SELECT c.*, me.state AS my_state, me.joined_at AS my_joined_at,
               conv.kind AS chat_kind, conv.title AS chat_title
          FROM call_participants me
          JOIN calls c ON c.id = me.call_id
          LEFT JOIN conversations conv ON conv.id = c.conversation_id
         WHERE me.user_id = app_current_user()
           AND c.status = 'ended'
           AND (${before?.[0] ?? null}::timestamptz IS NULL
                OR (c.created_at, c.id) < (${before?.[0] ?? null}::timestamptz, ${before?.[1] ?? null}::uuid))
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT ${dto.limit + 1}
      `);
      const ids = result.rows.map((r) => r.id);
      const others = ids.length
        ? (await tx.execute<ParticipantRow>(sql`
            SELECT * FROM call_participants
             WHERE call_id = ANY (${uuidArray(ids)}::uuid[]) AND user_id <> app_current_user()
             ORDER BY call_id, joined_at NULLS LAST, user_id
          `)).rows
        : [];
      return { rows: result.rows, others };
    });

    const page = rows.slice(0, dto.limit);
    const people = await this.chats.peopleById(others.map((p) => p.user_id));
    const me = this.me();
    const last = page.at(-1);

    return {
      items: page.map((r) => {
        const outgoing = r.started_by === me;
        const status = callOutcome({
          outgoing,
          answered: r.answered_at !== null,
          endReason: r.end_reason,
          myState: r.my_state,
          iJoined: !outgoing && r.my_joined_at !== null,
        });
        return {
          id: r.id,
          chatId: r.conversation_id,
          chatKind: r.chat_kind,
          /** The group's name; null for a direct call (use peers). */
          chatTitle: r.chat_kind === 'group' ? r.chat_title : null,
          type: r.type,
          direction: outgoing ? 'outgoing' : 'incoming',
          status,
          startedAt: iso(r.created_at),
          durationSec: status === 'answered' ? seconds(r.answered_at, r.ended_at) : null,
          peers: others
            .filter((p) => p.call_id === r.id)
            .map((p) => {
              const person = people.get(p.user_id);
              return {
                id: p.user_id,
                name: person?.name ?? null,
                avatarUrl: person?.avatarUrl ?? null,
                /** Did they join? (group calls) */
                joined: p.joined_at !== null,
              };
            }),
        };
      }),
      nextCursor: rows.length > dto.limit && last ? encodeCursor([iso(last.created_at)!, last.id]) : null,
    };
  }

  /**
   * `POST /webhooks/livekit`, signature checked first. participant_joined /
   * participant_left / room_finished keep the call right when a phone dies;
   * every other event is acknowledged and ignored. Runs with no user: the
   * function refuses a signed-in request.
   */
  async webhook(body: string, authorization: string | undefined) {
    const e = await this.livekit.receive(body, authorization);
    if (!e.room || !['participant_joined', 'participant_left', 'room_finished'].includes(e.event)) {
      return { ok: true };
    }
    const identity = e.identity && UUID.test(e.identity) ? e.identity : null;
    // A public route: no actor, so app_current_user() is NULL, as the function
    // requires. It cannot read the call tables either: the function says who to tell.
    const result = await this.db.tx((tx) =>
      tx.execute<WebhookRow>(sql`SELECT * FROM app_call_webhook(${e.room}, ${e.event}, ${identity}::uuid)`),
    );
    const row = result.rows[0];
    if (!row?.user_ids?.length) return { ok: true };
    const userIds = row.user_ids;
    const base = { userIds, callId: row.call_id, chatId: row.chat_id };
    if (row.ended) {
      this.events.publish({ type: 'call.ended', ...base, endReason: row.end_reason });
      this.events.publish({ type: 'chat.updated', chatId: row.chat_id, userIds });
      await this.livekit.closeRoom(e.room);
    } else if (row.changed && identity) {
      this.events.publish({
        type: 'call.participant',
        ...base,
        userId: identity,
        state: e.event === 'participant_joined' ? 'joined' : 'left',
      });
    }
    return { ok: true };
  }

  // ─── Internals ──────────────────────────────────────────────────────────

  /** The call as the caller now sees it, with a token for its room. Only after a function let them in. */
  private async joined(callId: string) {
    const { chatKind, ...call } = await this.present(callId, true);
    const token = await this.livekit.token(call.roomName, this.me());
    return { call, chatKind, token, url: this.livekit.serverUrl };
  }

  /**
   * `call.ringing` to the people a new call rings (app open: the incoming
   * call screen at once). A group call does not ring anyone with a block
   * either way with the caller: `app_call_start()` left them out.
   */
  private async ring(call: PresentedCall) {
    const ringing = call.participants.filter((p) => p.state === 'ringing').map((p) => p.userId);
    if (!ringing.length) return;
    const me = this.me();
    const person = (await this.chats.peopleById([me])).get(me);
    this.events.publish({
      type: 'call.ringing',
      userIds: ringing,
      callId: call.id,
      chatId: call.chatId,
      callType: call.type,
      call,
      // Name and photo only: never a phone number.
      caller: { id: me, name: person?.name ?? null, avatarUrl: person?.avatarUrl ?? null },
    });
  }

  /** A call.* event to everyone in the call (all their devices), the caller included. */
  private tell(call: PresentedCall, event: CallEventBody) {
    const userIds = call.participants.map((p) => p.userId);
    if (!userIds.length) return;
    this.events.publish({ ...event, userIds, callId: call.id, chatId: call.chatId } as ChatEvent);
  }

  /** My state in the call before an action, to know what changed. */
  private async myState(callId: string): Promise<string | null> {
    const r = await this.db.tx((tx) =>
      tx.execute<{ state: string }>(sql`
        SELECT state FROM call_participants WHERE call_id = ${callId}::uuid AND user_id = app_current_user()
      `),
    );
    return r.rows[0]?.state ?? null;
  }

  /** The call line went in: close the room, refresh every member's chat list. */
  private async afterEnd(callId: string) {
    const call = await this.db.tx((tx) => this.callRow(tx, callId));
    await this.livekit.closeRoom(call.room_name);
    const members = await this.chats.liveMembers(call.conversation_id).catch(() => [] as string[]);
    if (members.length) this.events.publish({ type: 'chat.updated', chatId: call.conversation_id, userIds: members });
  }

  private async present(callId: string, withKind = false) {
    const { call, participants, chatKind } = await this.db.tx(async (tx) => {
      const call = await this.callRow(tx, callId);
      const participants = await tx.execute<ParticipantRow>(sql`
        SELECT * FROM call_participants WHERE call_id = ${callId}::uuid ORDER BY joined_at NULLS LAST, user_id
      `);
      const kind = withKind
        ? (await tx.execute<{ kind: 'direct' | 'group' }>(sql`
            SELECT kind FROM conversations WHERE id = ${call.conversation_id}::uuid
          `)).rows[0]?.kind ?? null
        : null;
      return { call, participants: participants.rows, chatKind: kind };
    });
    return {
      chatKind,
      id: call.id,
      chatId: call.conversation_id,
      type: call.type,
      status: call.status,
      endReason: call.end_reason,
      startedBy: call.started_by,
      roomName: call.room_name,
      createdAt: iso(call.created_at),
      answeredAt: iso(call.answered_at),
      endedAt: iso(call.ended_at),
      participants: participants.map((p) => ({
        userId: p.user_id,
        state: p.state,
        joinedAt: iso(p.joined_at),
        leftAt: iso(p.left_at),
      })),
    };
  }

  private async callRow(tx: Tx, callId: string): Promise<CallRow> {
    const r = await tx.execute<CallRow>(sql`SELECT * FROM calls WHERE id = ${callId}::uuid`);
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }

  private me(): string {
    const id = ActorContext.userId();
    if (!id) throw new BadRequestException('No user');
    return id;
  }
}
