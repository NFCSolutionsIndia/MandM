ALTER TABLE "scheduled_jobs" DROP CONSTRAINT "ck_jobs_kind";--> statement-breakpoint
ALTER TABLE "scheduled_jobs" ADD CONSTRAINT "ck_jobs_kind" CHECK ("kind" IN ('capsule_delivery', 'on_this_day', 'recap', 'reassurance', 'contact_refresh', 'retention_purge', 'integrity_sweep', 'export_assembly', 'search_index', 'chat_push', 'chat_invite_push', 'call_timeout', 'call_ring_push', 'call_missed_push'));--> statement-breakpoint
-- ─── Backend-49: calls ring at once (push + WebSocket) ──────────────────────
--
-- 1. A new call queues `call_ring_push` and NOTIFYs mm_jobs: the worker
--    LISTENs and sends the high-priority data push at once instead of after
--    its idle sleep (the phone must ring within 2 s).
-- 2. When people miss a call (it ended while ringing for them, or a group
--    call rang out for them while it went on), `call_missed_push` is queued
--    with exactly those people, so nobody is told twice.
-- 3. A group call no longer rings anyone with a block either way with the
--    caller (D-22: never push to a blocked person).
-- 4. The worker reads who to push through the functions at the end; it has
--    no grant on the call tables.

-- Not callable by the API. A job due now, and a nudge for a sleeping worker
-- (delivered when the transaction commits).
CREATE FUNCTION app_call_queue_job(p_kind varchar, p_payload jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO scheduled_jobs (id, kind, run_at, payload, state)
  VALUES (uuid_generate_v7(), p_kind, now(), p_payload, 'pending');
  PERFORM pg_notify('mm_jobs', p_kind);
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_call_finish(p_call uuid, p_reason varchar) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_call   calls%ROWTYPE;
  v_now    timestamptz := now();
  v_missed uuid[];
BEGIN
  SELECT * INTO v_call FROM calls c WHERE c.id = p_call FOR UPDATE;
  IF v_call.id IS NULL OR v_call.status = 'ended' THEN
    RETURN false;
  END IF;

  UPDATE calls
     SET status = 'ended', end_reason = p_reason, ended_at = v_now
   WHERE id = p_call;
  WITH m AS (
    UPDATE call_participants
       SET state = 'missed'
     WHERE call_id = p_call AND state = 'ringing'
    RETURNING user_id
  )
  SELECT array_agg(m.user_id) INTO v_missed FROM m;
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

  IF v_missed IS NOT NULL THEN
    PERFORM app_call_queue_job('call_missed_push',
                               jsonb_build_object('callId', p_call, 'userIds', to_jsonb(v_missed)));
  END IF;
  RETURN true;
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_call_start(p_conv uuid, p_type varchar)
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

  -- Backend-49: a group call does not ring anyone with a block either way.
  INSERT INTO call_participants (call_id, user_id, state, joined_at)
  SELECT v_id, cm.user_id,
         CASE WHEN cm.user_id = v_me THEN 'joined' ELSE 'ringing' END,
         CASE WHEN cm.user_id = v_me THEN now() END
    FROM conversation_members cm
    JOIN users u ON u.id = cm.user_id AND u.deleted_at IS NULL
   WHERE cm.conversation_id = p_conv AND cm.left_at IS NULL
     AND (cm.user_id = v_me OR NOT app_chat_blocked(cm.user_id));

  INSERT INTO scheduled_jobs (id, kind, run_at, payload, state)
  VALUES (uuid_generate_v7(), 'call_timeout', now() + interval '45 seconds',
          jsonb_build_object('callId', v_id), 'pending');
  PERFORM app_call_queue_job('call_ring_push', jsonb_build_object('callId', v_id));

  RETURN QUERY SELECT v_id, true;
END;
$$;
--> statement-breakpoint

-- Now also says who it just marked missed in a group call that goes on, so
-- the worker can tell the others (call.participant missed). A new return
-- type, so dropped and created again.
DROP FUNCTION app_call_timeout(uuid);
--> statement-breakpoint
CREATE FUNCTION app_call_timeout(p_call uuid)
  RETURNS TABLE (ended boolean, room_name varchar, missed uuid[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_call   calls%ROWTYPE;
  v_missed uuid[];
BEGIN
  SELECT * INTO v_call FROM calls c WHERE c.id = p_call FOR UPDATE;
  IF v_call.id IS NULL OR v_call.status = 'ended' THEN
    RETURN QUERY SELECT false, v_call.room_name, NULL::uuid[];
    RETURN;
  END IF;
  IF v_call.answered_at IS NULL THEN
    RETURN QUERY SELECT app_call_finish(p_call, 'missed'), v_call.room_name, NULL::uuid[];
    RETURN;
  END IF;
  WITH m AS (
    UPDATE call_participants p
       SET state = 'missed'
     WHERE p.call_id = p_call AND p.state = 'ringing'
    RETURNING p.user_id
  )
  SELECT array_agg(m.user_id) INTO v_missed FROM m;
  IF v_missed IS NOT NULL THEN
    PERFORM app_call_queue_job('call_missed_push',
                               jsonb_build_object('callId', p_call, 'userIds', to_jsonb(v_missed)));
  END IF;
  RETURN QUERY SELECT false, v_call.room_name, v_missed;
END;
$$;
--> statement-breakpoint

-- The webhook now says what changed and who to tell, so the API can send
-- call.participant / call.ended (it runs with no user and cannot read the
-- call tables itself). A new return type, so dropped and created again.
DROP FUNCTION app_call_webhook(varchar, varchar, uuid);
--> statement-breakpoint
CREATE FUNCTION app_call_webhook(p_room varchar, p_event varchar, p_identity uuid)
  RETURNS TABLE (call_id uuid, chat_id uuid, changed boolean, ended boolean,
                 end_reason varchar, user_ids uuid[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_call    calls%ROWTYPE;
  v_changed boolean := false;
  v_ended   boolean := false;
BEGIN
  IF app_current_user() IS NOT NULL THEN
    RAISE EXCEPTION 'not for a signed-in request' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_call FROM calls c WHERE c.room_name = p_room FOR UPDATE;
  IF v_call.id IS NULL OR v_call.status = 'ended' THEN
    RETURN;
  END IF;

  IF p_event = 'participant_joined' AND p_identity IS NOT NULL THEN
    -- Only someone the API let in (they hold a token): ringing or rejoining.
    UPDATE call_participants p
       SET state = 'joined', joined_at = COALESCE(p.joined_at, now()), left_at = NULL
     WHERE p.call_id = v_call.id AND p.user_id = p_identity AND p.state IN ('ringing', 'left');
    v_changed := FOUND;
    IF v_changed AND p_identity IS DISTINCT FROM v_call.started_by AND v_call.answered_at IS NULL THEN
      UPDATE calls c SET status = 'ongoing', answered_at = now() WHERE c.id = v_call.id;
    END IF;
  ELSIF p_event = 'participant_left' AND p_identity IS NOT NULL THEN
    UPDATE call_participants p
       SET state = 'left', left_at = now()
     WHERE p.call_id = v_call.id AND p.user_id = p_identity AND p.state = 'joined';
    v_changed := FOUND;
    IF NOT EXISTS (SELECT 1 FROM call_participants p WHERE p.call_id = v_call.id AND p.state = 'joined') THEN
      v_ended := app_call_finish(v_call.id,
                                 CASE WHEN v_call.answered_at IS NOT NULL THEN 'completed' ELSE 'failed' END);
    END IF;
  ELSIF p_event = 'room_finished' THEN
    v_ended := app_call_finish(v_call.id,
                               CASE WHEN v_call.answered_at IS NOT NULL THEN 'completed' ELSE 'failed' END);
  END IF;

  RETURN QUERY
    SELECT v_call.id, v_call.conversation_id, v_changed, v_ended,
           (SELECT c.end_reason::varchar FROM calls c WHERE c.id = v_call.id),
           (SELECT array_agg(p.user_id) FROM call_participants p WHERE p.call_id = v_call.id);
END;
$$;
--> statement-breakpoint

-- ─── For the worker (mm_worker has no grant on the call tables) ─────────────

-- Who the ringing push goes to: those it still rings, while it has not
-- ended, live accounts, no block either way with the caller. With the
-- caller's name and photo (never a phone number) and the chat.
CREATE FUNCTION app_call_ring_targets(p_call uuid)
  RETURNS TABLE (user_id uuid, chat_id uuid, chat_kind varchar, chat_title varchar,
                 call_type varchar, caller_id uuid, caller_name varchar, caller_avatar_key varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT p.user_id, c.conversation_id, conv.kind::varchar, conv.title::varchar,
         c.type::varchar, c.started_by, caller.name::varchar, av.storage_key::varchar
    FROM calls c
    JOIN call_participants p ON p.call_id = c.id AND p.state = 'ringing'
    JOIN users target ON target.id = p.user_id AND target.deleted_at IS NULL
    JOIN conversations conv ON conv.id = c.conversation_id
    LEFT JOIN users caller ON caller.id = c.started_by
    LEFT JOIN media_assets av ON av.id = caller.avatar_media_id AND av.deleted_at IS NULL
   WHERE c.id = p_call
     AND c.status <> 'ended'
     AND NOT EXISTS (SELECT 1 FROM user_blocks b
                      WHERE (b.blocker_id = p.user_id AND b.blocked_id = c.started_by)
                         OR (b.blocker_id = c.started_by AND b.blocked_id = p.user_id))
$$;
--> statement-breakpoint

-- Who the "Missed call" push goes to, of p_users: still marked missed, live,
-- no block either way. `muted`: their chat is muted (Backend-36): the silent
-- "stop ringing" push still goes, the notification does not.
CREATE FUNCTION app_call_missed_targets(p_call uuid, p_users uuid[])
  RETURNS TABLE (user_id uuid, muted boolean, chat_id uuid, chat_kind varchar, chat_title varchar,
                 call_type varchar, end_reason varchar, caller_name varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT p.user_id,
         COALESCE(cm.muted_until > now(), false),
         c.conversation_id, conv.kind::varchar, conv.title::varchar,
         c.type::varchar, c.end_reason::varchar, caller.name::varchar
    FROM calls c
    JOIN call_participants p ON p.call_id = c.id AND p.state = 'missed' AND p.user_id = ANY (p_users)
    JOIN users target ON target.id = p.user_id AND target.deleted_at IS NULL
    JOIN conversations conv ON conv.id = c.conversation_id
    LEFT JOIN conversation_members cm ON cm.conversation_id = c.conversation_id AND cm.user_id = p.user_id
    LEFT JOIN users caller ON caller.id = c.started_by
   WHERE c.id = p_call
     AND NOT EXISTS (SELECT 1 FROM user_blocks b
                      WHERE (b.blocker_id = p.user_id AND b.blocked_id = c.started_by)
                         OR (b.blocker_id = c.started_by AND b.blocked_id = p.user_id))
$$;
--> statement-breakpoint

-- For the worker's call.* events after the ring timeout: the chat, how the
-- call stands, and everyone it rang.
CREATE FUNCTION app_call_audience(p_call uuid)
  RETURNS TABLE (chat_id uuid, status varchar, end_reason varchar, user_ids uuid[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT c.conversation_id, c.status::varchar, c.end_reason::varchar,
         (SELECT array_agg(p.user_id) FROM call_participants p WHERE p.call_id = c.id)
    FROM calls c
   WHERE c.id = p_call
$$;
--> statement-breakpoint

-- ─── Grants ─────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION app_call_queue_job(varchar, jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_timeout(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_webhook(varchar, varchar, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_ring_targets(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_missed_targets(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_call_audience(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_webhook(varchar, varchar, uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_timeout(uuid) TO mm_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_ring_targets(uuid) TO mm_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_missed_targets(uuid, uuid[]) TO mm_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_call_audience(uuid) TO mm_worker;
