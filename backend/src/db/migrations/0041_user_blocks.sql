CREATE TABLE "user_blocks" (
	"blocker_id" uuid NOT NULL,
	"blocked_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_user_blocks" PRIMARY KEY("blocker_id","blocked_id"),
	CONSTRAINT "ck_user_blocks_not_self" CHECK ("user_blocks"."blocker_id" <> "user_blocks"."blocked_id")
);
--> statement-breakpoint
ALTER TABLE "user_blocks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "user_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reporter_id" uuid NOT NULL,
	"reported_id" uuid NOT NULL,
	"reason" varchar(16) NOT NULL,
	"note" varchar(500),
	"message_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" varchar(16) DEFAULT 'open' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_user_reports_reason" CHECK ("reason" IN ('spam', 'harassment', 'inappropriate', 'other')),
	CONSTRAINT "ck_user_reports_status" CHECK ("status" IN ('open', 'reviewed'))
);
--> statement-breakpoint
ALTER TABLE "user_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocker_id_users_id_fk" FOREIGN KEY ("blocker_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocked_id_users_id_fk" FOREIGN KEY ("blocked_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_reports" ADD CONSTRAINT "user_reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_reports" ADD CONSTRAINT "user_reports_reported_id_users_id_fk" FOREIGN KEY ("reported_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_user_blocks_blocked" ON "user_blocks" USING btree ("blocked_id");--> statement-breakpoint
CREATE INDEX "ix_user_reports_open" ON "user_reports" USING btree ("created_at") WHERE "user_reports"."status" = 'open';--> statement-breakpoint
CREATE INDEX "ix_user_reports_reported" ON "user_reports" USING btree ("reported_id");--> statement-breakpoint

-- ─── Backend-42: block, unblock, report (D-22 defaults) ─────────────────────
--
-- New SQLSTATE: MMB03 → 403 { code: "chat_blocked" }.

-- The blocker reads their own list; nobody reads who blocked them. Writes go
-- through the functions below.
REVOKE ALL ON user_blocks FROM mm_app;
--> statement-breakpoint
GRANT SELECT ON user_blocks TO mm_app;
--> statement-breakpoint
CREATE POLICY user_blocks_own ON user_blocks FOR SELECT
  USING (blocker_id = app_current_user());
--> statement-breakpoint

-- Reports are written by app_user_report only and never read back by users.
REVOKE ALL ON user_reports FROM mm_app;
--> statement-breakpoint

-- ─── Helpers ────────────────────────────────────────────────────────────────

-- A block between the caller and p_user, either way.
CREATE FUNCTION app_chat_blocked(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_blocks b
     WHERE (b.blocker_id = app_current_user() AND b.blocked_id = p_user)
        OR (b.blocker_id = p_user AND b.blocked_id = app_current_user())
  )
$$;
--> statement-breakpoint

-- p_user blocked the caller: the caller stops seeing their photo, About,
-- online and last seen.
CREATE FUNCTION app_chat_blocked_me(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_blocks b
     WHERE b.blocker_id = p_user AND b.blocked_id = app_current_user()
  )
$$;
--> statement-breakpoint

-- For the API: which of p_ids have a block with the caller, and which way.
CREATE FUNCTION app_chat_blocks(p_ids uuid[])
  RETURNS TABLE (user_id uuid, by_me boolean, by_them boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT u.id,
         bool_or(b.blocker_id = app_current_user()),
         bool_or(b.blocked_id = app_current_user())
    FROM unnest(p_ids) AS u(id)
    JOIN user_blocks b
      ON (b.blocker_id = app_current_user() AND b.blocked_id = u.id)
      OR (b.blocker_id = u.id AND b.blocked_id = app_current_user())
   GROUP BY u.id
$$;
--> statement-breakpoint

-- Sending in a DIRECT chat with a block either way is refused. Groups are
-- unchanged.
CREATE FUNCTION app_chat_send_blocked(p_conv uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM conversations c
      JOIN conversation_members o ON o.conversation_id = c.id AND o.user_id <> app_current_user()
     WHERE c.id = p_conv AND c.kind = 'direct' AND app_chat_blocked(o.user_id)
  )
$$;
--> statement-breakpoint

-- ─── Block, unblock, list ───────────────────────────────────────────────────

-- Block (idempotent). Open requests between the two stop counting: one from
-- them to me is hidden from me (they are not told, as with Delete), mine to
-- them is cancelled, and their group invites to me are hidden.
CREATE FUNCTION app_user_block(p_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me uuid := app_current_user();
BEGIN
  IF v_me IS NULL OR NOT app_chat_user_live(p_user) THEN
    RAISE EXCEPTION 'no such user' USING ERRCODE = '42501';
  END IF;

  INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (v_me, p_user)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE chat_requests r SET hidden_by_recipient = true
   WHERE r.status = 'open' AND r.from_user = p_user AND r.to_user = v_me;
  UPDATE chat_requests r SET status = 'cancelled', decided_at = now()
   WHERE r.status = 'open' AND r.kind = 'direct' AND r.from_user = v_me AND r.to_user = p_user;

  INSERT INTO audit_logs (id, actor_type, actor_id, action, resource_type, resource_id, metadata)
  VALUES (uuid_generate_v7(), 'user', v_me, 'user.blocked', 'user', p_user, '{}'::jsonb);
END;
$$;
--> statement-breakpoint

-- Unblock (idempotent). Nothing is re-delivered: messages were never sent.
CREATE FUNCTION app_user_unblock(p_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me uuid := app_current_user();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;
  DELETE FROM user_blocks b WHERE b.blocker_id = v_me AND b.blocked_id = p_user;
  IF FOUND THEN
    INSERT INTO audit_logs (id, actor_type, actor_id, action, resource_type, resource_id, metadata)
    VALUES (uuid_generate_v7(), 'user', v_me, 'user.unblocked', 'user', p_user, '{}'::jsonb);
  END IF;
END;
$$;
--> statement-breakpoint

-- People I blocked, newest first, keyset on (created_at, id). I still see
-- their name and photo here: they did not block me.
CREATE FUNCTION app_user_blocked_list(p_before_at timestamptz, p_before_id uuid, p_limit integer)
  RETURNS TABLE (id uuid, name varchar, username varchar, avatar_key varchar,
                 deleted boolean, blocked_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.name::varchar, u.username::varchar,
         CASE WHEN u.deleted_at IS NULL THEN av.storage_key END::varchar,
         u.deleted_at IS NOT NULL, b.created_at
    FROM user_blocks b
    JOIN users u ON u.id = b.blocked_id
    LEFT JOIN media_assets av ON av.id = u.avatar_media_id AND av.deleted_at IS NULL
   WHERE b.blocker_id = app_current_user()
     AND (p_before_at IS NULL OR (b.created_at, b.blocked_id) < (p_before_at, p_before_id))
   ORDER BY b.created_at DESC, b.blocked_id DESC
   LIMIT LEAST(GREATEST(p_limit, 1), 101)
$$;
--> statement-breakpoint

-- ─── Report ─────────────────────────────────────────────────────────────────

-- A report, with the last 5 messages p_user sent me in our direct chat
-- (deleted ones too: the report is the evidence). 20 reports an hour at most.
-- With p_block, the same as app_user_block as well.
CREATE FUNCTION app_user_report(p_user uuid, p_reason varchar, p_note varchar, p_block boolean)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me  uuid := app_current_user();
  v_id  uuid := uuid_generate_v7();
  v_key varchar;
  v_ids uuid[];
BEGIN
  IF v_me IS NULL OR NOT app_chat_user_live(p_user) THEN
    RAISE EXCEPTION 'no such user' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM user_reports r
       WHERE r.reporter_id = v_me AND r.created_at > now() - interval '1 hour') >= 20 THEN
    RAISE EXCEPTION 'too many reports; try again later' USING ERRCODE = 'MM429';
  END IF;

  v_key := least(v_me::text, p_user::text) || ':' || greatest(v_me::text, p_user::text);
  SELECT COALESCE(array_agg(x.id ORDER BY x.id DESC), '{}') INTO v_ids
    FROM (SELECT m.id
            FROM conversations c
            JOIN messages m ON m.conversation_id = c.id
           WHERE c.direct_key = v_key AND m.sender_id = p_user AND m.kind <> 'system'
           ORDER BY m.id DESC
           LIMIT 5) x;

  INSERT INTO user_reports (id, reporter_id, reported_id, reason, note, message_ids)
  VALUES (v_id, v_me, p_user, p_reason, NULLIF(btrim(p_note), ''), v_ids);

  INSERT INTO audit_logs (id, actor_type, actor_id, action, resource_type, resource_id, metadata)
  VALUES (uuid_generate_v7(), 'user', v_me, 'user.reported', 'user', p_user,
          jsonb_build_object('reportId', v_id, 'reason', p_reason, 'messages', cardinality(v_ids),
                             'block', COALESCE(p_block, false)));

  IF p_block THEN
    PERFORM app_user_block(p_user);
  END IF;
  RETURN v_id;
END;
$$;
--> statement-breakpoint

-- ─── Existing functions that now know about blocks ──────────────────────────

-- Who may chat directly: never with a block either way.
CREATE OR REPLACE FUNCTION app_chat_can_reach(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT app_chat_user_live(p_user)
     AND (app_shares_vault(p_user) OR app_chat_connected(p_user) OR app_shares_direct_chat(p_user))
     AND NOT app_chat_blocked(p_user)
$$;
--> statement-breakpoint

-- Chat request: MMB03 with a block either way.
CREATE OR REPLACE FUNCTION app_chat_request(p_user uuid)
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

  -- Backend-42: a block either way stops requests (unblock first).
  IF app_chat_blocked(p_user) THEN
    RAISE EXCEPTION 'chat_blocked' USING ERRCODE = 'MMB03';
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

-- Accepting a direct request: MMB03 with a block either way.
CREATE OR REPLACE FUNCTION app_chat_request_accept(p_request uuid)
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
  -- Backend-42: no chat starts while either has blocked the other.
  IF v_kind = 'direct' AND app_chat_blocked(v_from) THEN
    RAISE EXCEPTION 'chat_blocked' USING ERRCODE = 'MMB03';
  END IF;
  chat_id := app_chat_accept_request(p_request);
  kind := v_kind;
  from_user := v_from;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

-- New group: blocked people are left out (neither added nor invited).
CREATE OR REPLACE FUNCTION app_chat_create_group(p_title varchar, p_members uuid[], p_avatar uuid)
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

  -- Backend-42: someone blocked either way is neither added nor invited,
  -- and the response does not say so (the creator is not told of a block).
  SELECT COALESCE(array_agg(u), '{}') INTO v_others
    FROM unnest(v_others) u
   WHERE NOT app_chat_blocked(u);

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

-- Adding to a group: the same.
CREATE OR REPLACE FUNCTION app_chat_add_members(p_conv uuid, p_users uuid[])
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

  -- Backend-42: as for a new group, blocked people are left out silently.
  SELECT COALESCE(array_agg(u), '{}') INTO v_new
    FROM unnest(v_new) u
   WHERE NOT app_chat_blocked(u);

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

-- Username search: people I blocked are hidden from me; someone who blocked
-- me is found without their photo.
CREATE OR REPLACE FUNCTION app_user_search(p_q text, p_after text, p_limit integer)
  RETURNS TABLE (id uuid, username varchar, name varchar, avatar_key varchar, relation varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  WITH page AS (
    SELECT u.id, u.username, u.name, u.avatar_media_id
      FROM users u
     WHERE u.deleted_at IS NULL
       AND u.id IS DISTINCT FROM app_current_user()
       -- Backend-42: people I blocked are not found by me; I am still found
       -- by them, without my photo, and "Request" fails.
       AND NOT EXISTS (SELECT 1 FROM user_blocks b
                        WHERE b.blocker_id = app_current_user() AND b.blocked_id = u.id)
       AND (u.username::text COLLATE "C") LIKE
           (replace(replace(replace(lower(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%') COLLATE "C"
       AND (p_after IS NULL OR (u.username::text COLLATE "C") > (p_after COLLATE "C"))
     ORDER BY (u.username::text COLLATE "C")
     LIMIT p_limit
  )
  SELECT p.id, p.username::varchar, p.name::varchar, CASE WHEN app_chat_blocked_me(p.id) THEN NULL ELSE av.storage_key END::varchar,
         app_chat_relation(p.id)
    FROM page p
    LEFT JOIN media_assets av ON av.id = p.avatar_media_id AND av.deleted_at IS NULL
   ORDER BY (p.username::text COLLATE "C")
$$;
--> statement-breakpoint

-- Contact info (Backend-41) gains the block state. Someone who blocked me
-- shows no photo, About, online or last seen.
DROP FUNCTION app_chat_contact(uuid);
--> statement-breakpoint

CREATE FUNCTION app_chat_contact(p_conv uuid)
  RETURNS TABLE (user_id uuid, name varchar, username varchar, avatar_key varchar,
                 avatar_thumb_key varchar, about varchar, about_updated_at timestamptz,
                 last_seen_at timestamptz, deleted boolean, relation varchar,
                 blocked_by_me boolean, blocked_by_them boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT x.id,
         x.name::varchar,
         x.username::varchar,
         CASE WHEN x.visible THEN av.storage_key END::varchar,
         CASE WHEN x.visible THEN av.thumb_key END::varchar,
         CASE WHEN x.visible THEN x.about END::varchar,
         CASE WHEN x.visible THEN x.about_updated_at END,
         CASE WHEN x.visible THEN x.last_seen_at END,
         x.deleted,
         app_chat_relation(x.id),
         x.by_me,
         x.by_them
    FROM (
      SELECT u.*, u.deleted_at IS NOT NULL AS deleted,
             EXISTS (SELECT 1 FROM user_blocks b
                      WHERE b.blocker_id = app_current_user() AND b.blocked_id = u.id) AS by_me,
             EXISTS (SELECT 1 FROM user_blocks b
                      WHERE b.blocker_id = u.id AND b.blocked_id = app_current_user()) AS by_them,
             u.deleted_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM user_blocks b
                                WHERE b.blocker_id = u.id AND b.blocked_id = app_current_user()) AS visible
        FROM conversations c
        JOIN conversation_members me ON me.conversation_id = c.id AND me.user_id = app_current_user()
        JOIN conversation_members o ON o.conversation_id = c.id AND o.user_id <> app_current_user()
        JOIN users u ON u.id = o.user_id
       WHERE c.id = p_conv
         AND c.kind = 'direct'
    ) x
    LEFT JOIN media_assets av ON av.id = x.avatar_media_id AND av.deleted_at IS NULL
$$;
--> statement-breakpoint

-- ─── Grants ─────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION app_chat_blocked(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_blocked_me(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_blocks(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_send_blocked(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_block(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_unblock(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_blocked_list(timestamptz, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_report(uuid, varchar, varchar, boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_contact(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_blocked(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_blocked_me(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_blocks(uuid[]) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_send_blocked(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_block(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_unblock(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_blocked_list(timestamptz, uuid, integer) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_report(uuid, varchar, varchar, boolean) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_contact(uuid) TO mm_app;
