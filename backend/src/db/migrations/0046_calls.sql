CREATE TABLE "call_participants" (
	"call_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"state" varchar(16) DEFAULT 'ringing' NOT NULL,
	"joined_at" timestamp (3) with time zone,
	"left_at" timestamp (3) with time zone,
	CONSTRAINT "pk_call_participants" PRIMARY KEY("call_id","user_id"),
	CONSTRAINT "ck_call_participants_state" CHECK ("state" IN ('ringing', 'joined', 'left', 'declined', 'missed'))
);
--> statement-breakpoint
ALTER TABLE "call_participants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"type" varchar(16) NOT NULL,
	"started_by" uuid,
	"status" varchar(16) DEFAULT 'ringing' NOT NULL,
	"end_reason" varchar(16),
	"room_name" varchar(64) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp (3) with time zone,
	"ended_at" timestamp (3) with time zone,
	CONSTRAINT "ck_calls_type" CHECK ("type" IN ('voice', 'video')),
	CONSTRAINT "ck_calls_status" CHECK ("status" IN ('ringing', 'ongoing', 'ended')),
	CONSTRAINT "ck_calls_end_reason" CHECK ("end_reason" IN ('completed', 'cancelled', 'declined', 'missed', 'failed')),
	CONSTRAINT "ck_calls_ended" CHECK (("calls"."status" = 'ended') = ("calls"."ended_at" IS NOT NULL AND "calls"."end_reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "calls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduled_jobs" DROP CONSTRAINT "ck_jobs_kind";--> statement-breakpoint
ALTER TABLE "call_participants" ADD CONSTRAINT "call_participants_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_participants" ADD CONSTRAINT "call_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_call_participants_user" ON "call_participants" USING btree ("user_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_calls_room" ON "calls" USING btree ("room_name");--> statement-breakpoint
CREATE INDEX "ix_calls_conversation" ON "calls" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_calls_live" ON "calls" USING btree ("conversation_id") WHERE "calls"."status" <> 'ended';--> statement-breakpoint
ALTER TABLE "scheduled_jobs" ADD CONSTRAINT "ck_jobs_kind" CHECK ("kind" IN ('capsule_delivery', 'on_this_day', 'recap', 'reassurance', 'contact_refresh', 'retention_purge', 'integrity_sweep', 'export_assembly', 'search_index', 'chat_push', 'chat_invite_push', 'call_timeout'));--> statement-breakpoint
-- ─── Backend-48: voice and video calls (D-23) ──────────────────────────────
--
-- The API decides who may call whom and hands out LiveKit tokens; audio and
-- video go between the phones and LiveKit. These rows say who may join a
-- call and how it ended.
--
-- Reads (policies below): a call and its participants are visible to the
-- chat's current members, and to anyone the call rang (their history).
-- Writes: only the SECURITY DEFINER functions below. The API never writes
-- these tables directly.
--
-- Errors (src/chats/chats.errors.ts): 42501 → 404, MM400 → 400, MM403 → 403,
-- MMB03 → 403 chat_blocked, MMC09 → 409 busy, MMF09 → 409 call_full,
-- MME09 → 409 call_ended.
REVOKE ALL ON calls, call_participants FROM mm_app, mm_worker, mm_admin;
--> statement-breakpoint
GRANT SELECT ON calls, call_participants TO mm_app;
--> statement-breakpoint
-- One check for both tables. SECURITY DEFINER, because each table's policy
-- reading the other through RLS would recurse.
CREATE FUNCTION app_call_visible(p_call uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM calls c
     WHERE c.id = p_call
       AND (app_chat_role(c.conversation_id) IS NOT NULL
            OR EXISTS (SELECT 1 FROM call_participants p
                        WHERE p.call_id = c.id AND p.user_id = app_current_user()))
  )
$$;
--> statement-breakpoint
CREATE POLICY calls_read ON calls FOR SELECT
  USING (app_call_visible(id));
--> statement-breakpoint
CREATE POLICY call_participants_read ON call_participants FOR SELECT
  USING (app_call_visible(call_id));
--> statement-breakpoint

-- D-23: at most this many people in a group VIDEO call.
CREATE FUNCTION app_call_video_cap() RETURNS integer
  LANGUAGE sql IMMUTABLE
AS $$ SELECT 8 $$;
--> statement-breakpoint

-- Ringing, or in a call that has not ended (Backend-48 "busy").
CREATE FUNCTION app_call_busy(p_user uuid, p_states varchar[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM call_participants p
      JOIN calls c ON c.id = p.call_id
     WHERE p.user_id = p_user
       AND p.state = ANY (p_states)
       AND c.status <> 'ended'
  )
$$;
--> statement-breakpoint

-- Not callable by the API. Ends a call once: everyone still ringing missed
-- it, everyone in it has left, and ONE system message "call" goes into the
-- chat with { callId, type, status, durationSec }. status is how the call
-- went for the chat line: answered | cancelled | declined | missed.
CREATE FUNCTION app_call_finish(p_call uuid, p_reason varchar) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_call calls%ROWTYPE;
  v_now  timestamptz := now();
BEGIN
  SELECT * INTO v_call FROM calls c WHERE c.id = p_call FOR UPDATE;
  IF v_call.id IS NULL OR v_call.status = 'ended' THEN
    RETURN false;
  END IF;

  UPDATE calls
     SET status = 'ended', end_reason = p_reason, ended_at = v_now
   WHERE id = p_call;
  UPDATE call_participants
     SET state = 'missed'
   WHERE call_id = p_call AND state = 'ringing';
  UPDATE call_participants
     SET state = 'left', left_at = v_now
   WHERE call_id = p_call AND state = 'joined';

  INSERT INTO messages (id, conversation_id, sender_id, kind, meta)
  VALUES (uuid_generate_v7(), v_call.conversation_id, v_call.started_by, 'system',
          jsonb_build_object(
            'action', 'call',
            'actorId', v_call.started_by,
            'callId', v_call.id,
            'type', v_call.type,
            'status', CASE p_reason WHEN 'completed' THEN 'answered'
                                    WHEN 'failed' THEN 'missed'
                                    ELSE p_reason END,
            'durationSec', CASE WHEN v_call.answered_at IS NOT NULL
                                THEN floor(extract(epoch FROM v_now - v_call.answered_at))::integer END));
  RETURN true;
END;
$$;
--> statement-breakpoint

-- The caller joins (or rejoins) a call: the D-23 cap on group video, the
-- answered time when anyone but the caller is first in. Not callable by the API.
CREATE FUNCTION app_call_join(p_call uuid, p_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_call  calls%ROWTYPE;
  v_state varchar;
BEGIN
  SELECT * INTO v_call FROM calls c WHERE c.id = p_call FOR UPDATE;
  SELECT p.state INTO v_state FROM call_participants p WHERE p.call_id = p_call AND p.user_id = p_user;
  IF v_state = 'joined' THEN
    RETURN;
  END IF;
  IF v_call.type = 'video'
     AND (SELECT count(*) FROM call_participants p
           WHERE p.call_id = p_call AND p.state = 'joined') >= app_call_video_cap() THEN
    RAISE EXCEPTION 'call is full' USING ERRCODE = 'MMF09';
  END IF;

  INSERT INTO call_participants (call_id, user_id, state, joined_at)
  VALUES (p_call, p_user, 'joined', now())
  ON CONFLICT (call_id, user_id) DO UPDATE
     SET state = 'joined',
         joined_at = COALESCE(call_participants.joined_at, EXCLUDED.joined_at),
         left_at = NULL;

  IF p_user IS DISTINCT FROM v_call.started_by AND v_call.answered_at IS NULL THEN
    UPDATE calls SET status = 'ongoing', answered_at = now() WHERE id = p_call;
  END IF;
END;
$$;
--> statement-breakpoint

-- POST /chats/{id}/calls. A new call rings every other current member; the
-- caller is in it at once. A direct chat: only someone I may message (D-19)
-- and with no block either way (D-22); 409 busy when they are ringing or in
-- a call, or I am in one. A group with a call going on: join that instead
-- (is_new false). The ring timeout is a call_timeout job 45 s ahead.
CREATE FUNCTION app_call_start(p_conv uuid, p_type varchar)
  RETURNS TABLE (call_id uuid, is_new boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me    uuid := app_current_user();
  v_kind  varchar;
  v_other uuid;
  v_id    uuid;
BEGIN
  IF p_type IS NULL OR p_type NOT IN ('voice', 'video') THEN
    RAISE EXCEPTION 'type must be voice or video' USING ERRCODE = 'MM400';
  END IF;

  -- One start at a time per chat.
  SELECT c.kind INTO v_kind FROM conversations c WHERE c.id = p_conv FOR UPDATE;
  IF v_kind IS NULL OR app_chat_role(p_conv) IS NULL THEN
    RAISE EXCEPTION 'no such chat' USING ERRCODE = '42501';
  END IF;

  IF v_kind = 'group' THEN
    SELECT c.id INTO v_id FROM calls c
     WHERE c.conversation_id = p_conv AND c.status <> 'ended'
     ORDER BY c.created_at DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      PERFORM app_call_join(v_id, v_me);
      RETURN QUERY SELECT v_id, false;
      RETURN;
    END IF;
  ELSE
    SELECT cm.user_id INTO v_other FROM conversation_members cm
     WHERE cm.conversation_id = p_conv AND cm.user_id <> v_me
     LIMIT 1;
    IF v_other IS NULL OR NOT app_chat_user_live(v_other) THEN
      RAISE EXCEPTION 'this person cannot be called' USING ERRCODE = 'MM403';
    END IF;
    IF app_chat_blocked(v_other) THEN
      RAISE EXCEPTION 'blocked' USING ERRCODE = 'MMB03';
    END IF;
    IF NOT app_chat_can_reach(v_other) THEN
      RAISE EXCEPTION 'you may not call this person' USING ERRCODE = 'MM403';
    END IF;
    -- Two people calling at once, or two chats calling one person: whoever
    -- takes the locks first wins; the other sees busy.
    PERFORM pg_advisory_xact_lock(hashtextextended('call:' || least(v_me, v_other)::text, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('call:' || greatest(v_me, v_other)::text, 0));
    IF app_call_busy(v_other, ARRAY['ringing', 'joined']::varchar[]) THEN
      RAISE EXCEPTION 'busy' USING ERRCODE = 'MMC09';
    END IF;
  END IF;

  IF app_call_busy(v_me, ARRAY['joined']::varchar[]) THEN
    RAISE EXCEPTION 'you are already in a call' USING ERRCODE = 'MMC09';
  END IF;

  v_id := uuid_generate_v7();
  INSERT INTO calls (id, conversation_id, type, started_by, status, room_name)
  VALUES (v_id, p_conv, p_type, v_me, 'ringing', 'call_' || v_id::text);

  INSERT INTO call_participants (call_id, user_id, state, joined_at)
  SELECT v_id, cm.user_id,
         CASE WHEN cm.user_id = v_me THEN 'joined' ELSE 'ringing' END,
         CASE WHEN cm.user_id = v_me THEN now() END
    FROM conversation_members cm
    JOIN users u ON u.id = cm.user_id AND u.deleted_at IS NULL
   WHERE cm.conversation_id = p_conv AND cm.left_at IS NULL;

  INSERT INTO scheduled_jobs (id, kind, run_at, payload, state)
  VALUES (uuid_generate_v7(), 'call_timeout', now() + interval '45 seconds',
          jsonb_build_object('callId', v_id), 'pending');

  RETURN QUERY SELECT v_id, true;
END;
$$;
--> statement-breakpoint

-- A call the caller may act on: its chat's current member. Locked.
CREATE FUNCTION app_call_for_me(p_call uuid) RETURNS calls
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_call calls%ROWTYPE;
BEGIN
  SELECT * INTO v_call FROM calls c WHERE c.id = p_call FOR UPDATE;
  IF v_call.id IS NULL OR app_chat_role(v_call.conversation_id) IS NULL THEN
    RAISE EXCEPTION 'no such call' USING ERRCODE = '42501';
  END IF;
  RETURN v_call;
END;
$$;
--> statement-breakpoint

-- POST /calls/{id}/accept, and POST /calls/{id}/token (rejoin after a drop).
-- A direct call: only the person it rang, while it has not ended. A group
-- call: any current member, while it has not ended (the cap applies).
CREATE FUNCTION app_call_accept(p_call uuid, p_rejoin boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me    uuid := app_current_user();
  v_call  calls%ROWTYPE := app_call_for_me(p_call);
  v_state varchar;
  v_kind  varchar;
BEGIN
  IF v_call.status = 'ended' THEN
    RAISE EXCEPTION 'call has ended' USING ERRCODE = 'MME09';
  END IF;
  SELECT c.kind INTO v_kind FROM conversations c WHERE c.id = v_call.conversation_id;
  SELECT p.state INTO v_state FROM call_participants p WHERE p.call_id = p_call AND p.user_id = v_me;

  IF p_rejoin THEN
    -- A token for someone in the call, or back in after LiveKit said they left.
    IF v_state IS NULL OR v_state NOT IN ('joined', 'left') THEN
      RAISE EXCEPTION 'not in this call' USING ERRCODE = 'MM403';
    END IF;
  ELSIF v_kind = 'direct' AND v_state IS DISTINCT FROM 'ringing' AND v_state IS DISTINCT FROM 'joined' THEN
    RAISE EXCEPTION 'call has ended' USING ERRCODE = 'MME09';
  END IF;

  PERFORM app_call_join(p_call, v_me);
END;
$$;
--> statement-breakpoint

-- POST /calls/{id}/decline. Only someone it is ringing; anything else is a
-- no-op. When nobody but the caller is left ringing or in it (a direct
-- call, or every one of a group said no), the call ends as declined.
CREATE FUNCTION app_call_decline(p_call uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me   uuid := app_current_user();
  v_call calls%ROWTYPE := app_call_for_me(p_call);
BEGIN
  IF v_call.status = 'ended' THEN
    RETURN false;
  END IF;
  UPDATE call_participants
     SET state = 'declined'
   WHERE call_id = p_call AND user_id = v_me AND state = 'ringing';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF v_call.answered_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM call_participants p
        WHERE p.call_id = p_call AND p.user_id IS DISTINCT FROM v_call.started_by
          AND p.state IN ('ringing', 'joined')) THEN
    RETURN app_call_finish(p_call, 'declined');
  END IF;
  RETURN false;
END;
$$;
--> statement-breakpoint

-- POST /calls/{id}/end. A direct call ends for both: completed if it was
-- answered, cancelled if the caller hung up first, declined if the person
-- it was ringing hung up. A group call: I leave (or decline, while it
-- rings for me); the last one out ends it. Returns whether it ended.
CREATE FUNCTION app_call_end(p_call uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me    uuid := app_current_user();
  v_call  calls%ROWTYPE := app_call_for_me(p_call);
  v_kind  varchar;
  v_state varchar;
BEGIN
  IF v_call.status = 'ended' THEN
    RETURN false;
  END IF;
  SELECT c.kind INTO v_kind FROM conversations c WHERE c.id = v_call.conversation_id;
  SELECT p.state INTO v_state FROM call_participants p WHERE p.call_id = p_call AND p.user_id = v_me;
  IF v_state IS NULL THEN
    RAISE EXCEPTION 'not in this call' USING ERRCODE = 'MM403';
  END IF;

  IF v_kind = 'direct' THEN
    IF v_call.answered_at IS NOT NULL THEN
      RETURN app_call_finish(p_call, 'completed');
    ELSIF v_me IS NOT DISTINCT FROM v_call.started_by THEN
      RETURN app_call_finish(p_call, 'cancelled');
    END IF;
    UPDATE call_participants SET state = 'declined' WHERE call_id = p_call AND user_id = v_me;
    RETURN app_call_finish(p_call, 'declined');
  END IF;

  IF v_state = 'ringing' THEN
    RETURN app_call_decline(p_call);
  END IF;
  UPDATE call_participants
     SET state = 'left', left_at = now()
   WHERE call_id = p_call AND user_id = v_me AND state = 'joined';
  IF NOT EXISTS (SELECT 1 FROM call_participants p WHERE p.call_id = p_call AND p.state = 'joined') THEN
    RETURN app_call_finish(p_call, CASE WHEN v_call.answered_at IS NOT NULL THEN 'completed' ELSE 'cancelled' END);
  END IF;
  RETURN false;
END;
$$;
--> statement-breakpoint

-- The worker's call_timeout job, 45 s after a call started. Nobody answered:
-- the call ends as missed. A group call someone answered goes on, and those
-- still ringing missed it. Returns whether the call ended, and its room.
CREATE FUNCTION app_call_timeout(p_call uuid)
  RETURNS TABLE (ended boolean, room_name varchar)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_call calls%ROWTYPE;
BEGIN
  SELECT * INTO v_call FROM calls c WHERE c.id = p_call FOR UPDATE;
  IF v_call.id IS NULL OR v_call.status = 'ended' THEN
    RETURN QUERY SELECT false, v_call.room_name;
    RETURN;
  END IF;
  IF v_call.answered_at IS NULL THEN
    RETURN QUERY SELECT app_call_finish(p_call, 'missed'), v_call.room_name;
    RETURN;
  END IF;
  UPDATE call_participants SET state = 'missed' WHERE call_id = p_call AND state = 'ringing';
  RETURN QUERY SELECT false, v_call.room_name;
END;
$$;
--> statement-breakpoint

-- POST /webhooks/livekit, AFTER the API has checked LiveKit's signature.
-- Keeps the call right when a phone dies: a participant LiveKit says left is
-- left, and when nobody is in it any more the call ends (completed if it was
-- answered, otherwise failed: the chat line says missed). room_finished ends
-- it the same way. Refused on a signed-in request: only the webhook route,
-- which runs with no user, may call it. Returns the call, or NULL.
CREATE FUNCTION app_call_webhook(p_room varchar, p_event varchar, p_identity uuid)
  RETURNS TABLE (call_id uuid, ended boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_call calls%ROWTYPE;
BEGIN
  IF app_current_user() IS NOT NULL THEN
    RAISE EXCEPTION 'not for a signed-in request' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_call FROM calls c WHERE c.room_name = p_room FOR UPDATE;
  IF v_call.id IS NULL OR v_call.status = 'ended' THEN
    RETURN QUERY SELECT v_call.id, false;
    RETURN;
  END IF;

  IF p_event = 'participant_joined' AND p_identity IS NOT NULL THEN
    -- Only someone the API let in (they hold a token): ringing or rejoining.
    IF EXISTS (SELECT 1 FROM call_participants p
                WHERE p.call_id = v_call.id AND p.user_id = p_identity
                  AND p.state IN ('ringing', 'joined', 'left')) THEN
      UPDATE call_participants
         SET state = 'joined', joined_at = COALESCE(joined_at, now()), left_at = NULL
       WHERE call_participants.call_id = v_call.id AND user_id = p_identity;
      IF p_identity IS DISTINCT FROM v_call.started_by AND v_call.answered_at IS NULL THEN
        UPDATE calls SET status = 'ongoing', answered_at = now() WHERE id = v_call.id;
      END IF;
    END IF;
    RETURN QUERY SELECT v_call.id, false;
    RETURN;
  END IF;

  IF p_event = 'participant_left' AND p_identity IS NOT NULL THEN
    UPDATE call_participants
       SET state = 'left', left_at = now()
     WHERE call_participants.call_id = v_call.id AND user_id = p_identity AND state = 'joined';
    IF EXISTS (SELECT 1 FROM call_participants p WHERE p.call_id = v_call.id AND p.state = 'joined') THEN
      RETURN QUERY SELECT v_call.id, false;
      RETURN;
    END IF;
  ELSIF p_event IS DISTINCT FROM 'room_finished' THEN
    RETURN QUERY SELECT v_call.id, false;
    RETURN;
  END IF;

  RETURN QUERY SELECT v_call.id,
    app_call_finish(v_call.id, CASE WHEN v_call.answered_at IS NOT NULL THEN 'completed' ELSE 'failed' END);
END;
$$;
--> statement-breakpoint

-- ─── Grants ─────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION app_call_visible(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_video_cap() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_busy(uuid, varchar[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_finish(uuid, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_join(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_start(uuid, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_for_me(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_accept(uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_decline(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_end(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_timeout(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_webhook(varchar, varchar, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_visible(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_start(uuid, varchar) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_accept(uuid, boolean) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_decline(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_end(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_webhook(varchar, varchar, uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_timeout(uuid) TO mm_worker;
