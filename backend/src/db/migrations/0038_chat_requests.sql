CREATE TABLE "chat_connections" (
	"user_a" uuid NOT NULL,
	"user_b" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_chat_connections" PRIMARY KEY("user_a","user_b"),
	CONSTRAINT "ck_chat_connections_order" CHECK ("chat_connections"."user_a" < "chat_connections"."user_b")
);
--> statement-breakpoint
ALTER TABLE "chat_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "chat_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" varchar(16) NOT NULL,
	"from_user" uuid NOT NULL,
	"to_user" uuid NOT NULL,
	"chat_id" uuid,
	"status" varchar(16) DEFAULT 'open' NOT NULL,
	"hidden_by_recipient" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp (3) with time zone,
	CONSTRAINT "ck_chat_requests_kind" CHECK ("kind" IN ('direct', 'group')),
	CONSTRAINT "ck_chat_requests_status" CHECK ("status" IN ('open', 'accepted', 'cancelled')),
	CONSTRAINT "ck_chat_requests_group" CHECK (("chat_requests"."kind" = 'group') = ("chat_requests"."chat_id" IS NOT NULL)),
	CONSTRAINT "ck_chat_requests_self" CHECK ("chat_requests"."from_user" <> "chat_requests"."to_user")
);
--> statement-breakpoint
ALTER TABLE "chat_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduled_jobs" DROP CONSTRAINT "ck_jobs_kind";--> statement-breakpoint
ALTER TABLE "chat_connections" ADD CONSTRAINT "chat_connections_user_a_users_id_fk" FOREIGN KEY ("user_a") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_connections" ADD CONSTRAINT "chat_connections_user_b_users_id_fk" FOREIGN KEY ("user_b") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_requests" ADD CONSTRAINT "chat_requests_from_user_users_id_fk" FOREIGN KEY ("from_user") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_requests" ADD CONSTRAINT "chat_requests_to_user_users_id_fk" FOREIGN KEY ("to_user") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_requests" ADD CONSTRAINT "chat_requests_chat_id_conversations_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_chat_connections_b" ON "chat_connections" USING btree ("user_b");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_chat_requests_open_pair" ON "chat_requests" USING btree (least("from_user", "to_user"),greatest("from_user", "to_user")) WHERE "chat_requests"."kind" = 'direct' AND "chat_requests"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "ux_chat_requests_open_invite" ON "chat_requests" USING btree ("chat_id","to_user") WHERE "chat_requests"."kind" = 'group' AND "chat_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "ix_chat_requests_to" ON "chat_requests" USING btree ("to_user","created_at");--> statement-breakpoint
CREATE INDEX "ix_chat_requests_from" ON "chat_requests" USING btree ("from_user","created_at");--> statement-breakpoint
ALTER TABLE "scheduled_jobs" ADD CONSTRAINT "ck_jobs_kind" CHECK ("kind" IN ('capsule_delivery', 'on_this_day', 'recap', 'reassurance', 'contact_refresh', 'retention_purge', 'integrity_sweep', 'export_assembly', 'search_index', 'chat_push', 'chat_invite_push'));
--> statement-breakpoint


-- ═══════════════════════════════════════════════════════════════════════════
--  Chat requests and username search (Backend-39, UserStory-14, D-19).
--  Hand-written below this line.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Anyone may FIND anyone by username. Chatting directly ("allowed") is for:
--   family     a shared live vault                        (D-18)
--   direct     an existing direct chat, e.g. one opened by
--              a verified email or phone                  (D-18)
--   connected  an accepted chat request, either direction (D-19)
-- Everyone else needs a request first; in a group they get an invite.
--
-- The API role can read neither table: a sender must not be able to learn
-- that the recipient deleted the request (D-19: it stays "Requested"). All
-- reads and writes go through the SECURITY DEFINER functions below, which
-- return only what each side may see.
--
-- Errors (src/chats/chats.errors.ts): 42501 → 404, MM400 → 400, MM403 → 403,
-- MM409 → 409, MM429 → 429.

-- ─── Who may chat directly ──────────────────────────────────────────────────

CREATE FUNCTION app_chat_connected(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM chat_connections c
     WHERE c.user_a = least(app_current_user(), p_user)
       AND c.user_b = greatest(app_current_user(), p_user)
  )
$$;
--> statement-breakpoint

CREATE FUNCTION app_shares_direct_chat(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM conversations c
     WHERE c.direct_key = least(app_current_user()::text, p_user::text) || ':'
                          || greatest(app_current_user()::text, p_user::text)
  )
$$;
--> statement-breakpoint

-- A live account other than the caller.
CREATE FUNCTION app_chat_user_live(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT p_user IS NOT NULL
     AND p_user IS DISTINCT FROM app_current_user()
     AND EXISTS (SELECT 1 FROM users u WHERE u.id = p_user AND u.deleted_at IS NULL)
$$;
--> statement-breakpoint

-- D-19 replaces D-18's "shares a vault or any chat": sharing a GROUP with
-- someone no longer lets you write to them directly or add them elsewhere.
CREATE OR REPLACE FUNCTION app_chat_can_reach(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT app_chat_user_live(p_user)
     AND (app_shares_vault(p_user) OR app_chat_connected(p_user) OR app_shares_direct_chat(p_user))
$$;
--> statement-breakpoint

-- family | connected | requested | incoming | none, from the caller's side.
-- A request the caller deleted shows as none to them; to its sender it is
-- still "requested".
CREATE FUNCTION app_chat_relation(p_user uuid) RETURNS varchar
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN app_shares_vault(p_user) THEN 'family'
    WHEN app_chat_connected(p_user) OR app_shares_direct_chat(p_user) THEN 'connected'
    WHEN EXISTS (SELECT 1 FROM chat_requests r
                  WHERE r.kind = 'direct' AND r.status = 'open'
                    AND r.from_user = app_current_user() AND r.to_user = p_user) THEN 'requested'
    WHEN EXISTS (SELECT 1 FROM chat_requests r
                  WHERE r.kind = 'direct' AND r.status = 'open' AND NOT r.hidden_by_recipient
                    AND r.from_user = p_user AND r.to_user = app_current_user()) THEN 'incoming'
    ELSE 'none'
  END::varchar
$$;
--> statement-breakpoint

-- ─── Internals (not granted to the API) ─────────────────────────────────────

-- The direct chat between two people, created if missing.
CREATE FUNCTION app_chat_direct_between(p_a uuid, p_b uuid, p_creator uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_key varchar := least(p_a::text, p_b::text) || ':' || greatest(p_a::text, p_b::text);
  v_id  uuid;
BEGIN
  SELECT c.id INTO v_id FROM conversations c WHERE c.direct_key = v_key;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  v_id := uuid_generate_v7();
  INSERT INTO conversations (id, kind, created_by, direct_key)
  VALUES (v_id, 'direct', p_creator, v_key)
  ON CONFLICT (direct_key) DO NOTHING;
  IF NOT FOUND THEN
    -- Both sides started it at the same moment; the other insert won.
    SELECT c.id INTO v_id FROM conversations c WHERE c.direct_key = v_key;
    RETURN v_id;
  END IF;
  INSERT INTO conversation_members (conversation_id, user_id) VALUES (v_id, p_a), (v_id, p_b);
  RETURN v_id;
END;
$$;
--> statement-breakpoint

-- Push to the other person, through the worker (Backend-31/38).
CREATE FUNCTION app_chat_queue_request_push(p_request uuid, p_event varchar) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  INSERT INTO scheduled_jobs (id, kind, run_at, payload, state)
  VALUES (uuid_generate_v7(), 'chat_invite_push', now(),
          jsonb_build_object('requestId', p_request, 'event', p_event), 'pending')
$$;
--> statement-breakpoint

-- Accept an open request addressed to the caller: connect and open the
-- direct chat, or join the group. Returns the chat.
CREATE FUNCTION app_chat_accept_request(p_request uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me  uuid := app_current_user();
  v_req chat_requests%ROWTYPE;
  v_id  uuid;
BEGIN
  SELECT * INTO v_req FROM chat_requests r WHERE r.id = p_request FOR UPDATE;
  IF v_req.id IS NULL OR v_req.to_user IS DISTINCT FROM v_me OR v_req.status <> 'open' THEN
    RAISE EXCEPTION 'no such request' USING ERRCODE = '42501';
  END IF;

  IF v_req.kind = 'direct' THEN
    IF NOT EXISTS (SELECT 1 FROM users u WHERE u.id = v_req.from_user AND u.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'no such request' USING ERRCODE = '42501';
    END IF;
    INSERT INTO chat_connections (user_a, user_b)
    VALUES (least(v_me, v_req.from_user), greatest(v_me, v_req.from_user))
    ON CONFLICT DO NOTHING;
    -- The system message puts the chat in both chat lists at once.
    v_id := app_chat_direct_between(v_req.from_user, v_me, v_req.from_user);
    PERFORM app_chat_system_message(v_id, 'accepted', ARRAY[v_req.from_user]);
  ELSE
    v_id := v_req.chat_id;
    IF NOT EXISTS (SELECT 1 FROM conversation_members cm
                    WHERE cm.conversation_id = v_id AND cm.user_id = v_me AND cm.left_at IS NULL) THEN
      IF (SELECT count(*) FROM conversation_members cm
           WHERE cm.conversation_id = v_id AND cm.left_at IS NULL) >= 50 THEN
        RAISE EXCEPTION 'the group is full' USING ERRCODE = 'MM409';
      END IF;
      -- Reads from now on, like anyone added (the Backend-36 window).
      INSERT INTO conversation_members AS cm (conversation_id, user_id, role, joined_at)
      VALUES (v_id, v_me, 'member', now())
      ON CONFLICT (conversation_id, user_id) DO UPDATE
         SET left_at = NULL, joined_at = now(), role = 'member',
             last_read_message_id = NULL, last_delivered_message_id = NULL, muted_until = NULL;
      PERFORM app_chat_system_message(v_id, 'joined', NULL);
    END IF;
  END IF;

  UPDATE chat_requests SET status = 'accepted', decided_at = now() WHERE id = v_req.id;
  PERFORM app_chat_queue_request_push(v_req.id, 'accepted');
  RETURN v_id;
END;
$$;
--> statement-breakpoint

-- ─── Requests ───────────────────────────────────────────────────────────────

-- "Message" on someone's profile:
--   allowed           → 'chat'      the direct chat (an open request between
--                                   the two is settled as accepted)
--   they asked me     → 'accepted'  their request is accepted (even one I
--                                   had deleted)
--   I already asked   → MM409
--   otherwise         → 'requested' a new request
-- At most 30 new requests an hour per sender (MM429), against spam.
CREATE FUNCTION app_chat_request(p_user uuid)
  RETURNS TABLE (outcome varchar, request_id uuid, chat_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me  uuid := app_current_user();
  v_req uuid;
BEGIN
  IF v_me IS NULL OR NOT app_chat_user_live(p_user) THEN
    RAISE EXCEPTION 'no such user' USING ERRCODE = '42501';
  END IF;

  IF app_chat_can_reach(p_user) THEN
    UPDATE chat_requests r SET status = 'accepted', decided_at = now()
     WHERE r.kind = 'direct' AND r.status = 'open'
       AND least(r.from_user, r.to_user) = least(v_me, p_user)
       AND greatest(r.from_user, r.to_user) = greatest(v_me, p_user);
    outcome := 'chat'; chat_id := app_chat_direct_between(v_me, p_user, v_me);
    RETURN NEXT;
    RETURN;
  END IF;

  FOR attempt IN 1..2 LOOP
    SELECT r.id INTO v_req FROM chat_requests r
     WHERE r.kind = 'direct' AND r.status = 'open' AND r.from_user = p_user AND r.to_user = v_me;
    IF v_req IS NOT NULL THEN
      outcome := 'accepted'; request_id := v_req; chat_id := app_chat_accept_request(v_req);
      RETURN NEXT;
      RETURN;
    END IF;

    IF EXISTS (SELECT 1 FROM chat_requests r
                WHERE r.kind = 'direct' AND r.status = 'open' AND r.from_user = v_me AND r.to_user = p_user) THEN
      RAISE EXCEPTION 'you already sent this person a request' USING ERRCODE = 'MM409';
    END IF;

    IF (SELECT count(*) FROM chat_requests r
         WHERE r.from_user = v_me AND r.kind = 'direct' AND r.created_at > now() - interval '1 hour') >= 30 THEN
      RAISE EXCEPTION 'too many chat requests; try again later' USING ERRCODE = 'MM429';
    END IF;

    v_req := uuid_generate_v7();
    INSERT INTO chat_requests (id, kind, from_user, to_user)
    VALUES (v_req, 'direct', v_me, p_user)
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
      PERFORM app_chat_queue_request_push(v_req, 'created');
      outcome := 'requested'; request_id := v_req;
      RETURN NEXT;
      RETURN;
    END IF;
    -- Both asked at the same moment and theirs won: go round once more and
    -- accept it.
    v_req := NULL;
  END LOOP;
  RAISE EXCEPTION 'you already sent this person a request' USING ERRCODE = 'MM409';
END;
$$;
--> statement-breakpoint

-- Accept (the recipient). Also says who sent it, to tell them.
CREATE FUNCTION app_chat_request_accept(p_request uuid)
  RETURNS TABLE (chat_id uuid, kind varchar, from_user uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_kind varchar;
  v_from uuid;
BEGIN
  SELECT r.kind, r.from_user INTO v_kind, v_from
    FROM chat_requests r
   WHERE r.id = p_request AND r.to_user = app_current_user();
  chat_id := app_chat_accept_request(p_request);
  kind := v_kind;
  from_user := v_from;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

-- Delete. The recipient only hides it: nobody is told, it stays open, the
-- sender still sees "Requested" and cannot send another (D-19). The sender
-- cancels it, and may ask again later. Returns 'hidden' or 'cancelled'.
CREATE FUNCTION app_chat_request_delete(p_request uuid) RETURNS varchar
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me  uuid := app_current_user();
  v_req chat_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_req FROM chat_requests r WHERE r.id = p_request AND r.status = 'open' FOR UPDATE;
  IF v_req.to_user = v_me THEN
    UPDATE chat_requests SET hidden_by_recipient = true WHERE id = v_req.id;
    RETURN 'hidden';
  END IF;
  IF v_req.from_user = v_me THEN
    UPDATE chat_requests SET status = 'cancelled', decided_at = now() WHERE id = v_req.id;
    RETURN 'cancelled';
  END IF;
  RAISE EXCEPTION 'no such request' USING ERRCODE = '42501';
END;
$$;
--> statement-breakpoint

-- Open requests, newest first. incoming: to the caller, not deleted by them.
-- sent: from the caller (deleted or not: the sender is never told).
-- p_only: that one request, if it is open and the caller may see it.
CREATE FUNCTION app_chat_requests(
  p_box varchar, p_before_at timestamptz, p_before_id uuid, p_limit integer, p_only uuid
) RETURNS TABLE (
    id uuid, kind varchar, box varchar, created_at timestamptz,
    user_id uuid, username varchar, name varchar, avatar_key varchar,
    chat_id uuid, chat_title varchar, chat_avatar_key varchar
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  WITH page AS (
    SELECT r.*,
           CASE WHEN r.to_user = app_current_user() THEN 'incoming' ELSE 'sent' END AS box
      FROM chat_requests r
     WHERE r.status = 'open'
       AND (
             (p_only IS NOT NULL AND r.id = p_only
              AND (r.from_user = app_current_user()
                   OR (r.to_user = app_current_user() AND NOT r.hidden_by_recipient)))
          OR (p_only IS NULL AND p_box = 'incoming'
              AND r.to_user = app_current_user() AND NOT r.hidden_by_recipient)
          OR (p_only IS NULL AND p_box = 'sent' AND r.from_user = app_current_user())
       )
       AND (p_before_at IS NULL OR (r.created_at, r.id) < (p_before_at, p_before_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT p_limit
  )
  SELECT p.id, p.kind::varchar, p.box::varchar, p.created_at,
         u.id, u.username::varchar, u.name::varchar, av.storage_key::varchar,
         c.id, c.title::varchar, cav.storage_key::varchar
    FROM page p
    JOIN users u ON u.id = CASE WHEN p.box = 'incoming' THEN p.from_user ELSE p.to_user END
                AND u.deleted_at IS NULL
    LEFT JOIN media_assets av ON av.id = u.avatar_media_id AND av.deleted_at IS NULL
    LEFT JOIN conversations c ON c.id = p.chat_id
    LEFT JOIN media_assets cav ON cav.id = c.avatar_media_id AND cav.deleted_at IS NULL
   ORDER BY p.created_at DESC, p.id DESC
$$;
--> statement-breakpoint

-- The badge on the Chats tab.
CREATE FUNCTION app_chat_request_count() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT count(*)::integer
    FROM chat_requests r
    JOIN users u ON u.id = r.from_user AND u.deleted_at IS NULL
   WHERE r.to_user = app_current_user() AND r.status = 'open' AND NOT r.hidden_by_recipient
$$;
--> statement-breakpoint

-- ─── Username search ────────────────────────────────────────────────────────

-- Usernames are lower case by rule (ck_users_username), so a byte-wise
-- ("C") index serves both the prefix LIKE and the order. Live accounts only.
CREATE INDEX ix_users_username_prefix ON users ((username::text) COLLATE "C")
  WHERE deleted_at IS NULL;
--> statement-breakpoint

-- Anyone by username prefix (at least 2 characters, checked by the API),
-- never the caller, never deleted accounts. Returns only what a profile
-- card shows: no email, phone, vaults or counts. Keyset on the username.
CREATE FUNCTION app_user_search(p_q text, p_after text, p_limit integer)
  RETURNS TABLE (id uuid, username varchar, name varchar, avatar_key varchar, relation varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  WITH page AS (
    SELECT u.id, u.username, u.name, u.avatar_media_id
      FROM users u
     WHERE u.deleted_at IS NULL
       AND u.id IS DISTINCT FROM app_current_user()
       AND (u.username::text COLLATE "C") LIKE
           (replace(replace(replace(lower(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%') COLLATE "C"
       AND (p_after IS NULL OR (u.username::text COLLATE "C") > (p_after COLLATE "C"))
     ORDER BY (u.username::text COLLATE "C")
     LIMIT p_limit
  )
  SELECT p.id, p.username::varchar, p.name::varchar, av.storage_key::varchar,
         app_chat_relation(p.id)
    FROM page p
    LEFT JOIN media_assets av ON av.id = p.avatar_media_id AND av.deleted_at IS NULL
   ORDER BY (p.username::text COLLATE "C")
$$;
--> statement-breakpoint

-- ─── Groups: allowed people are added, everyone else is invited ─────────────

DROP FUNCTION app_chat_create_group(varchar, uuid[], uuid);
--> statement-breakpoint

-- A new group: the caller is its admin. Allowed people join at once; anyone
-- else live gets an invite in their Requests and sees nothing until they
-- accept. 50 people at most, counting invites.
CREATE FUNCTION app_chat_create_group(p_title varchar, p_members uuid[], p_avatar uuid)
  RETURNS TABLE (chat_id uuid, added uuid[], invited uuid[], invite_ids uuid[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me      uuid := app_current_user();
  v_others  uuid[];
  v_added   uuid[];
  v_invited uuid[];
  v_ids     uuid[];
  v_id      uuid := uuid_generate_v7();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT u), '{}') INTO v_others
    FROM unnest(p_members) u
   WHERE u IS DISTINCT FROM v_me;

  IF cardinality(v_others) = 0 THEN
    RAISE EXCEPTION 'a group needs at least one other person' USING ERRCODE = 'MM400';
  END IF;
  IF cardinality(v_others) + 1 > 50 THEN
    RAISE EXCEPTION 'a group has at most 50 people' USING ERRCODE = 'MM400';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_others) u WHERE NOT app_chat_user_live(u)) THEN
    RAISE EXCEPTION 'someone in memberIds cannot be added' USING ERRCODE = 'MM400';
  END IF;

  SELECT COALESCE(array_agg(u ORDER BY u) FILTER (WHERE app_chat_can_reach(u)), '{}'),
         COALESCE(array_agg(u ORDER BY u) FILTER (WHERE NOT app_chat_can_reach(u)), '{}')
    INTO v_added, v_invited
    FROM unnest(v_others) u;

  INSERT INTO conversations (id, kind, title, avatar_media_id, created_by)
  VALUES (v_id, 'group', p_title, p_avatar, v_me);
  INSERT INTO conversation_members (conversation_id, user_id, role) VALUES (v_id, v_me, 'admin');
  INSERT INTO conversation_members (conversation_id, user_id, role)
  SELECT v_id, u, 'member' FROM unnest(v_added) u;

  WITH ins AS (
    INSERT INTO chat_requests (id, kind, from_user, to_user, chat_id)
    SELECT uuid_generate_v7(), 'group', v_me, u, v_id FROM unnest(v_invited) u
    RETURNING chat_requests.id AS rid, chat_requests.to_user AS uid
  )
  SELECT COALESCE(array_agg(ins.rid ORDER BY ins.uid), '{}') INTO v_ids FROM ins;
  PERFORM app_chat_queue_request_push(r, 'created') FROM unnest(v_ids) r;

  PERFORM app_chat_system_message(v_id, 'created', v_added);
  chat_id := v_id; added := v_added; invited := v_invited; invite_ids := v_ids;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

DROP FUNCTION app_chat_add_members(uuid, uuid[]);
--> statement-breakpoint

-- Add people to a group (admin). Allowed people join (someone who left comes
-- back and reads from now on); anyone else is invited, once: an open invite,
-- even one they deleted, is not sent again. 50 people at most, counting
-- open invites. invite_ids are the NEW invites, in the order of new_invited.
CREATE FUNCTION app_chat_add_members(p_conv uuid, p_users uuid[])
  RETURNS TABLE (added uuid[], invited uuid[], new_invited uuid[], invite_ids uuid[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me      uuid := app_current_user();
  v_role    varchar := app_chat_role(p_conv);
  v_kind    varchar;
  v_new     uuid[];
  v_added   uuid[];
  v_invited uuid[];
  v_fresh   uuid[];
  v_ids     uuid[];
BEGIN
  SELECT c.kind INTO v_kind FROM conversations c WHERE c.id = p_conv;
  IF v_role IS NULL OR v_kind IS NULL THEN
    RAISE EXCEPTION 'no such chat' USING ERRCODE = '42501';
  END IF;
  IF v_kind <> 'group' THEN
    RAISE EXCEPTION 'people are added to groups only' USING ERRCODE = 'MM400';
  END IF;
  IF v_role <> 'admin' THEN
    RAISE EXCEPTION 'only an admin can add people' USING ERRCODE = 'MM403';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT u), '{}') INTO v_new
    FROM unnest(p_users) u
   WHERE u IS DISTINCT FROM v_me
     AND NOT EXISTS (SELECT 1 FROM conversation_members cm
                      WHERE cm.conversation_id = p_conv AND cm.user_id = u AND cm.left_at IS NULL);

  IF EXISTS (SELECT 1 FROM unnest(v_new) u WHERE NOT app_chat_user_live(u)) THEN
    RAISE EXCEPTION 'someone in userIds cannot be added' USING ERRCODE = 'MM400';
  END IF;

  SELECT COALESCE(array_agg(u ORDER BY u) FILTER (WHERE app_chat_can_reach(u)), '{}'),
         COALESCE(array_agg(u ORDER BY u) FILTER (WHERE NOT app_chat_can_reach(u)), '{}')
    INTO v_added, v_invited
    FROM unnest(v_new) u;

  SELECT COALESCE(array_agg(u ORDER BY u), '{}') INTO v_fresh
    FROM unnest(v_invited) u
   WHERE NOT EXISTS (SELECT 1 FROM chat_requests r
                      WHERE r.kind = 'group' AND r.status = 'open'
                        AND r.chat_id = p_conv AND r.to_user = u);

  IF (SELECT count(*) FROM conversation_members cm
       WHERE cm.conversation_id = p_conv AND cm.left_at IS NULL)
     + (SELECT count(*) FROM chat_requests r
         WHERE r.kind = 'group' AND r.status = 'open' AND r.chat_id = p_conv
           AND NOT (r.to_user = ANY (v_added)))
     + cardinality(v_added) + cardinality(v_fresh) > 50 THEN
    RAISE EXCEPTION 'a group has at most 50 people' USING ERRCODE = 'MM400';
  END IF;

  IF cardinality(v_added) > 0 THEN
    INSERT INTO conversation_members AS cm (conversation_id, user_id, role, joined_at)
    SELECT p_conv, u, 'member', now() FROM unnest(v_added) u
    ON CONFLICT (conversation_id, user_id) DO UPDATE
       SET left_at = NULL, joined_at = now(), role = 'member',
           last_read_message_id = NULL, last_delivered_message_id = NULL, muted_until = NULL;
    -- Someone joining directly no longer needs the invite they had.
    UPDATE chat_requests r SET status = 'accepted', decided_at = now()
     WHERE r.kind = 'group' AND r.status = 'open' AND r.chat_id = p_conv AND r.to_user = ANY (v_added);
    PERFORM app_chat_system_message(p_conv, 'added', v_added);
  END IF;

  WITH ins AS (
    INSERT INTO chat_requests (id, kind, from_user, to_user, chat_id)
    SELECT uuid_generate_v7(), 'group', v_me, u, p_conv FROM unnest(v_fresh) u
    ON CONFLICT DO NOTHING
    RETURNING chat_requests.id AS rid, chat_requests.to_user AS uid
  )
  SELECT COALESCE(array_agg(ins.rid ORDER BY ins.uid), '{}'),
         COALESCE(array_agg(ins.uid ORDER BY ins.uid), '{}')
    INTO v_ids, v_fresh
    FROM ins;
  PERFORM app_chat_queue_request_push(r, 'created') FROM unnest(v_ids) r;

  added := v_added; invited := v_invited; new_invited := v_fresh; invite_ids := v_ids;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

-- ─── Contacts and people: connected people count too ────────────────────────

-- New chat → people: family, connected, people with a direct chat, and one
-- exact verified email/phone match for p_q. Group co-members no longer
-- count (D-19): message them through a request.
CREATE OR REPLACE FUNCTION app_chat_contacts(p_q text, p_limit integer)
  RETURNS TABLE (id uuid, name varchar, username varchar, avatar_key varchar, via varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  WITH reach AS (
    SELECT theirs.user_id AS id, 1 AS rank, 'family'::varchar AS via
      FROM vault_members mine
      JOIN vault_members theirs ON theirs.vault_id = mine.vault_id
     WHERE mine.user_id = app_current_user() AND mine.revoked_at IS NULL
       AND theirs.revoked_at IS NULL
    UNION ALL
    SELECT CASE WHEN c.user_a = app_current_user() THEN c.user_b ELSE c.user_a END, 2, 'connected'
      FROM chat_connections c
     WHERE app_current_user() IN (c.user_a, c.user_b)
    UNION ALL
    SELECT theirs.user_id, 3, 'chat'
      FROM conversation_members mine
      JOIN conversations cv ON cv.id = mine.conversation_id AND cv.kind = 'direct'
      JOIN conversation_members theirs ON theirs.conversation_id = mine.conversation_id
     WHERE mine.user_id = app_current_user()
    UNION ALL
    SELECT app_chat_find_user(p_q::citext, p_q), 4, 'contact'
     WHERE p_q IS NOT NULL
  ),
  best AS (
    SELECT DISTINCT ON (r.id) r.id, r.via
      FROM reach r
     WHERE r.id IS NOT NULL AND r.id IS DISTINCT FROM app_current_user()
     ORDER BY r.id, r.rank
  )
  SELECT u.id, u.name::varchar, u.username::varchar, av.storage_key::varchar, b.via
    FROM best b
    JOIN users u ON u.id = b.id AND u.deleted_at IS NULL
    LEFT JOIN media_assets av ON av.id = u.avatar_media_id AND av.deleted_at IS NULL
   WHERE p_q IS NULL
      OR b.via = 'contact'
      OR strpos(lower(u.name), lower(p_q)) > 0
      OR strpos(lower(u.username::text), lower(p_q)) > 0
   ORDER BY lower(u.name), u.id
   LIMIT p_limit
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_chat_people(p_ids uuid[])
  RETURNS TABLE (id uuid, name varchar, username varchar, avatar_key varchar,
                 last_seen_at timestamptz, deleted boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.name::varchar, u.username::varchar, av.storage_key::varchar,
         u.last_seen_at, u.deleted_at IS NOT NULL
    FROM users u
    LEFT JOIN media_assets av ON av.id = u.avatar_media_id AND av.deleted_at IS NULL
   WHERE u.id = ANY (p_ids)
     AND (u.id = app_current_user() OR app_shares_vault(u.id) OR app_shares_chat(u.id)
          OR app_chat_connected(u.id))
$$;
--> statement-breakpoint

-- POST /chats/direct by user id: a live account the caller may not chat with
-- directly is now 403 (MM403: send a request instead); unknown stays 404.
CREATE OR REPLACE FUNCTION app_chat_open_direct(p_user uuid, p_email citext, p_phone varchar)
  RETURNS TABLE (chat_id uuid, is_new boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me     uuid := app_current_user();
  v_other  uuid;
  v_key    varchar;
  v_exists boolean;
BEGIN
  IF v_me IS NULL THEN
    RETURN;
  END IF;

  IF p_user IS NOT NULL THEN
    IF NOT app_chat_user_live(p_user) THEN
      RETURN;
    END IF;
    IF NOT app_chat_can_reach(p_user) THEN
      RAISE EXCEPTION 'send a chat request first' USING ERRCODE = 'MM403';
    END IF;
    v_other := p_user;
  ELSE
    v_other := app_chat_find_user(p_email, p_phone);
    IF v_other IS NULL THEN
      RETURN;
    END IF;
  END IF;

  v_key := least(v_me::text, v_other::text) || ':' || greatest(v_me::text, v_other::text);
  v_exists := EXISTS (SELECT 1 FROM conversations c WHERE c.direct_key = v_key);
  chat_id := app_chat_direct_between(v_me, v_other, v_me);
  is_new := NOT v_exists;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

-- ─── Access ─────────────────────────────────────────────────────────────────

-- The API reads both tables only through the functions above.
REVOKE ALL ON chat_requests FROM mm_app;
--> statement-breakpoint
REVOKE ALL ON chat_connections FROM mm_app;
--> statement-breakpoint
-- The worker reads requests to word the push; it never writes them.
REVOKE INSERT, UPDATE, DELETE ON chat_requests FROM mm_worker;
--> statement-breakpoint
REVOKE ALL ON chat_connections FROM mm_worker;
--> statement-breakpoint
CREATE POLICY chat_requests_worker ON chat_requests FOR SELECT TO mm_worker USING (true);
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_chat_connected(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_shares_direct_chat(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_user_live(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_relation(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_direct_between(uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_queue_request_push(uuid, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_accept_request(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_request(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_request_accept(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_request_delete(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_requests(varchar, timestamptz, uuid, integer, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_request_count() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_search(text, text, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_create_group(varchar, uuid[], uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_add_members(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app_chat_relation(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_request(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_request_accept(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_request_delete(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_requests(varchar, timestamptz, uuid, integer, uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_request_count() TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_search(text, text, integer) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_create_group(varchar, uuid[], uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_add_members(uuid, uuid[]) TO mm_app;
