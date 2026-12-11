CREATE TABLE "conversation_members" (
	"conversation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" varchar(16) DEFAULT 'member' NOT NULL,
	"joined_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp (3) with time zone,
	"muted_until" timestamp (3) with time zone,
	"last_read_message_id" uuid,
	"last_delivered_message_id" uuid,
	CONSTRAINT "pk_conversation_members" PRIMARY KEY("conversation_id","user_id"),
	CONSTRAINT "ck_conversation_members_role" CHECK ("role" IN ('admin', 'member'))
);
--> statement-breakpoint
ALTER TABLE "conversation_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" varchar(16) NOT NULL,
	"title" varchar(100),
	"avatar_media_id" uuid,
	"created_by" uuid,
	"direct_key" varchar(73),
	"last_message_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_conversations_kind" CHECK ("kind" IN ('direct', 'group')),
	CONSTRAINT "ck_conversations_direct_key" CHECK (("conversations"."kind" = 'direct') = ("conversations"."direct_key" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "message_hidden" (
	"user_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_message_hidden" PRIMARY KEY("user_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "message_hidden" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"sender_id" uuid,
	"client_id" uuid,
	"kind" varchar(16) NOT NULL,
	"body" varchar(4000),
	"media_id" uuid,
	"reply_to_id" uuid,
	"meta" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp (3) with time zone,
	"deleted_at" timestamp (3) with time zone,
	"deleted_for_everyone" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_messages_kind" CHECK ("kind" IN ('text', 'photo', 'video', 'voice', 'system'))
);
--> statement-breakpoint
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conversation_members" ADD CONSTRAINT "conversation_members_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_members" ADD CONSTRAINT "conversation_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_avatar_media_id_media_assets_id_fk" FOREIGN KEY ("avatar_media_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_hidden" ADD CONSTRAINT "message_hidden_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_hidden" ADD CONSTRAINT "message_hidden_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_media_id_media_assets_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_reply_to_id_messages_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_conversation_members_user" ON "conversation_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_conversations_direct" ON "conversations" USING btree ("direct_key");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_messages_client" ON "messages" USING btree ("sender_id","client_id");--> statement-breakpoint
CREATE INDEX "ix_messages_conversation" ON "messages" USING btree ("conversation_id","id");--> statement-breakpoint

-- ═══════════════════════════════════════════════════════════════════════════
--  Chats (Backend-36, UserStory-13). Hand-written below this line.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Chats belong to people, not vaults, so every policy is keyed on membership.
-- What a member may read is a WINDOW: messages written from the moment they
-- joined until the moment they left (or for as long as they stay). Someone
-- added to a group does not read what was said before; someone who left or
-- was removed keeps what they already had, and sees nothing new.
--
-- Who is in a chat is changed only by the SECURITY DEFINER functions at the
-- end of this file, which apply D-18 (who may reach whom) and write the
-- "created / added / left / removed" system messages. The API role has no
-- INSERT or DELETE policy on conversations or conversation_members, and may
-- UPDATE only its own mute and tick columns.
--
-- Errors the API maps (src/chats/chats.errors.ts):
--   42501 → 404  not a member (or no such chat): indistinguishable, on purpose
--   MM400 → 400  a request the rules refuse (e.g. leaving a direct chat)
--   MM403 → 403  a member who is not an admin
--   MM409 → 409  too late to delete for everyone

-- ─── Helpers ────────────────────────────────────────────────────────────────

-- The caller's reading window in a chat, NULL if they were never in it.
CREATE FUNCTION app_chat_window(p_conv uuid) RETURNS tstzrange
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT tstzrange(cm.joined_at, COALESCE(cm.left_at, 'infinity'::timestamptz), '[]')
    FROM conversation_members cm
   WHERE cm.conversation_id = p_conv
     AND cm.user_id = app_current_user()
$$;
--> statement-breakpoint

-- The caller's role in a chat they are still in, else NULL.
CREATE FUNCTION app_chat_role(p_conv uuid) RETURNS varchar
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT cm.role::varchar
    FROM conversation_members cm
   WHERE cm.conversation_id = p_conv
     AND cm.user_id = app_current_user()
     AND cm.left_at IS NULL
$$;
--> statement-breakpoint

-- The caller and p_user are, or were, in a chat together.
CREATE FUNCTION app_shares_chat(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM conversation_members mine
      JOIN conversation_members theirs ON theirs.conversation_id = mine.conversation_id
     WHERE mine.user_id = app_current_user()
       AND theirs.user_id = p_user
  )
$$;
--> statement-breakpoint

-- D-18: the caller may start a chat with, or add to a group, a live account
-- they share a vault or a chat with. Anyone else only by their verified email
-- or phone (app_chat_find_user), and only into a direct chat.
CREATE FUNCTION app_chat_can_reach(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT p_user IS NOT NULL
     AND p_user IS DISTINCT FROM app_current_user()
     AND EXISTS (SELECT 1 FROM users u WHERE u.id = p_user AND u.deleted_at IS NULL)
     AND (app_shares_vault(p_user) OR app_shares_chat(p_user))
$$;
--> statement-breakpoint

-- One live account whose VERIFIED email or phone is exactly this, never the
-- caller. NULL if none, or if two accounts share the number.
CREATE FUNCTION app_chat_find_user(p_email citext, p_phone varchar) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN count(*) = 1 THEN min(u.id::text)::uuid END
    FROM users u
   WHERE u.deleted_at IS NULL
     AND u.id IS DISTINCT FROM app_current_user()
     AND (   (p_email IS NOT NULL AND u.email = p_email AND u.email_verified_at IS NOT NULL)
          OR (p_phone IS NOT NULL AND u.phone = p_phone AND u.phone_verified_at IS NOT NULL))
$$;
--> statement-breakpoint

-- Not callable by the API: only the functions below write system messages.
CREATE FUNCTION app_chat_system_message(p_conv uuid, p_action varchar, p_users uuid[])
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  INSERT INTO messages (id, conversation_id, sender_id, kind, meta)
  VALUES (uuid_generate_v7(), p_conv, app_current_user(), 'system',
          jsonb_build_object('action', p_action,
                             'actorId', app_current_user(),
                             'userIds', COALESCE(to_jsonb(p_users), '[]'::jsonb)))
$$;
--> statement-breakpoint

-- The chat list orders by the newest message.
CREATE FUNCTION app_messages_touch_conversation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE conversations
     SET last_message_at = GREATEST(COALESCE(last_message_at, NEW.created_at), NEW.created_at)
   WHERE id = NEW.conversation_id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER trg_messages_touch_conversation
  AFTER INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION app_messages_touch_conversation();
--> statement-breakpoint

-- ─── Policies ───────────────────────────────────────────────────────────────

CREATE POLICY conversations_read ON conversations FOR SELECT
  USING (app_chat_window(id) IS NOT NULL);
--> statement-breakpoint

CREATE POLICY conversation_members_read ON conversation_members FOR SELECT
  USING (app_chat_window(conversation_id) IS NOT NULL);
--> statement-breakpoint

-- Own row only, and (by the column grant below) only mute and ticks.
CREATE POLICY conversation_members_own ON conversation_members FOR UPDATE
  USING (user_id = app_current_user())
  WITH CHECK (user_id = app_current_user());
--> statement-breakpoint

CREATE POLICY messages_read ON messages FOR SELECT
  USING (app_chat_window(conversation_id) @> created_at);
--> statement-breakpoint

-- A member writes as themselves, never a system message.
CREATE POLICY messages_send ON messages FOR INSERT
  WITH CHECK (
    sender_id = app_current_user()
    AND kind <> 'system'
    AND app_chat_role(conversation_id) IS NOT NULL
  );
--> statement-breakpoint

CREATE POLICY message_hidden_own ON message_hidden FOR ALL
  USING (user_id = app_current_user())
  WITH CHECK (user_id = app_current_user());
--> statement-breakpoint

-- Default privileges (0002) gave mm_app everything on new tables; take back
-- what only the functions may do.
REVOKE INSERT, UPDATE, DELETE ON conversations FROM mm_app;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON conversation_members FROM mm_app;
--> statement-breakpoint
GRANT UPDATE (muted_until, last_read_message_id, last_delivered_message_id)
  ON conversation_members TO mm_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON messages FROM mm_app;
--> statement-breakpoint
REVOKE UPDATE ON message_hidden FROM mm_app;
--> statement-breakpoint

-- ─── Starting and changing chats ────────────────────────────────────────────

-- The one direct chat between the caller and another person, created on
-- first use. By user id (must be reachable, D-18), or by a verified email or
-- phone (anyone with the app). No row returned = not reachable / not found.
CREATE FUNCTION app_chat_open_direct(p_user uuid, p_email citext, p_phone varchar)
  RETURNS TABLE (chat_id uuid, is_new boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me    uuid := app_current_user();
  v_other uuid;
  v_key   varchar;
  v_id    uuid;
BEGIN
  IF v_me IS NULL THEN
    RETURN;
  END IF;

  IF p_user IS NOT NULL THEN
    IF NOT app_chat_can_reach(p_user) THEN
      RETURN;
    END IF;
    v_other := p_user;
  ELSE
    v_other := app_chat_find_user(p_email, p_phone);
    IF v_other IS NULL THEN
      RETURN;
    END IF;
  END IF;

  v_key := least(v_me::text, v_other::text) || ':' || greatest(v_me::text, v_other::text);

  SELECT c.id INTO v_id FROM conversations c WHERE c.direct_key = v_key;
  IF v_id IS NOT NULL THEN
    chat_id := v_id; is_new := false;
    RETURN NEXT;
    RETURN;
  END IF;

  v_id := uuid_generate_v7();
  INSERT INTO conversations (id, kind, created_by, direct_key)
  VALUES (v_id, 'direct', v_me, v_key)
  ON CONFLICT (direct_key) DO NOTHING;

  IF NOT FOUND THEN
    -- Both sides started it at the same moment; the other insert won.
    SELECT c.id INTO v_id FROM conversations c WHERE c.direct_key = v_key;
    chat_id := v_id; is_new := false;
    RETURN NEXT;
    RETURN;
  END IF;

  INSERT INTO conversation_members (conversation_id, user_id)
  VALUES (v_id, v_me), (v_id, v_other);

  chat_id := v_id; is_new := true;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

-- A new group: the caller is its admin. Every other member must be reachable.
-- At most 50 people (D-18). The avatar was checked by the API.
CREATE FUNCTION app_chat_create_group(p_title varchar, p_members uuid[], p_avatar uuid)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me     uuid := app_current_user();
  v_others uuid[];
  v_id     uuid := uuid_generate_v7();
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
  IF EXISTS (SELECT 1 FROM unnest(v_others) u WHERE NOT app_chat_can_reach(u)) THEN
    RAISE EXCEPTION 'someone in memberIds cannot be added' USING ERRCODE = 'MM400';
  END IF;

  INSERT INTO conversations (id, kind, title, avatar_media_id, created_by)
  VALUES (v_id, 'group', p_title, p_avatar, v_me);

  INSERT INTO conversation_members (conversation_id, user_id, role)
  VALUES (v_id, v_me, 'admin');
  INSERT INTO conversation_members (conversation_id, user_id, role)
  SELECT v_id, u, 'member' FROM unnest(v_others) u;

  PERFORM app_chat_system_message(v_id, 'created', v_others);
  RETURN v_id;
END;
$$;
--> statement-breakpoint

-- Rename a group or change its photo (admin). NULL p_title / p_avatar with
-- the matching p_set_* false means "leave as it is".
CREATE FUNCTION app_chat_update_group(
  p_conv uuid, p_set_title boolean, p_title varchar, p_set_avatar boolean, p_avatar uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_role varchar := app_chat_role(p_conv);
  v_kind varchar;
BEGIN
  SELECT c.kind INTO v_kind FROM conversations c WHERE c.id = p_conv;
  IF v_role IS NULL OR v_kind IS NULL THEN
    RAISE EXCEPTION 'no such chat' USING ERRCODE = '42501';
  END IF;
  IF v_kind <> 'group' THEN
    RAISE EXCEPTION 'only a group has a title and photo' USING ERRCODE = 'MM400';
  END IF;
  IF v_role <> 'admin' THEN
    RAISE EXCEPTION 'only an admin can change the group' USING ERRCODE = 'MM403';
  END IF;

  UPDATE conversations
     SET title = CASE WHEN p_set_title THEN p_title ELSE title END,
         avatar_media_id = CASE WHEN p_set_avatar THEN p_avatar ELSE avatar_media_id END
   WHERE id = p_conv;

  IF p_set_title THEN
    PERFORM app_chat_system_message(p_conv, 'renamed', NULL);
  END IF;
  IF p_set_avatar THEN
    PERFORM app_chat_system_message(p_conv, 'photo', NULL);
  END IF;
END;
$$;
--> statement-breakpoint

-- Add people to a group (admin). Someone who left before comes back, and
-- reads only from now on. Returns how many were added.
CREATE FUNCTION app_chat_add_members(p_conv uuid, p_users uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_role  varchar := app_chat_role(p_conv);
  v_kind  varchar;
  v_new   uuid[];
  v_count integer;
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

  -- Not already in it.
  SELECT COALESCE(array_agg(DISTINCT u), '{}') INTO v_new
    FROM unnest(p_users) u
   WHERE NOT EXISTS (SELECT 1 FROM conversation_members cm
                      WHERE cm.conversation_id = p_conv AND cm.user_id = u AND cm.left_at IS NULL);

  IF cardinality(v_new) = 0 THEN
    RETURN 0;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_new) u WHERE NOT app_chat_can_reach(u)) THEN
    RAISE EXCEPTION 'someone in userIds cannot be added' USING ERRCODE = 'MM400';
  END IF;
  IF (SELECT count(*) FROM conversation_members cm
       WHERE cm.conversation_id = p_conv AND cm.left_at IS NULL) + cardinality(v_new) > 50 THEN
    RAISE EXCEPTION 'a group has at most 50 people' USING ERRCODE = 'MM400';
  END IF;

  INSERT INTO conversation_members AS cm (conversation_id, user_id, role, joined_at)
  SELECT p_conv, u, 'member', now() FROM unnest(v_new) u
  ON CONFLICT (conversation_id, user_id) DO UPDATE
     SET left_at = NULL, joined_at = now(), role = 'member',
         last_read_message_id = NULL, last_delivered_message_id = NULL, muted_until = NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM app_chat_system_message(p_conv, 'added', v_new);
  RETURN v_count;
END;
$$;
--> statement-breakpoint

-- Leave a group (p_user = the caller), or remove someone from it (admin).
-- A group left without an admin promotes whoever has been in it longest.
CREATE FUNCTION app_chat_remove_member(p_conv uuid, p_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me   uuid := app_current_user();
  v_role varchar := app_chat_role(p_conv);
  v_kind varchar;
BEGIN
  SELECT c.kind INTO v_kind FROM conversations c WHERE c.id = p_conv;
  IF v_role IS NULL OR v_kind IS NULL THEN
    RAISE EXCEPTION 'no such chat' USING ERRCODE = '42501';
  END IF;
  IF v_kind <> 'group' THEN
    RAISE EXCEPTION 'a direct chat cannot be left' USING ERRCODE = 'MM400';
  END IF;

  IF p_user IS DISTINCT FROM v_me THEN
    IF v_role <> 'admin' THEN
      RAISE EXCEPTION 'only an admin can remove people' USING ERRCODE = 'MM403';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM conversation_members cm
                    WHERE cm.conversation_id = p_conv AND cm.user_id = p_user
                      AND cm.left_at IS NULL) THEN
      RAISE EXCEPTION 'not in this group' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Written before the person goes, so it is inside their window too.
  PERFORM app_chat_system_message(
    p_conv,
    CASE WHEN p_user IS DISTINCT FROM v_me THEN 'removed' ELSE 'left' END,
    ARRAY[p_user]);

  UPDATE conversation_members
     SET left_at = now()
   WHERE conversation_id = p_conv AND user_id = p_user AND left_at IS NULL;

  IF NOT EXISTS (SELECT 1 FROM conversation_members cm
                  WHERE cm.conversation_id = p_conv AND cm.left_at IS NULL AND cm.role = 'admin') THEN
    UPDATE conversation_members
       SET role = 'admin'
     WHERE (conversation_id, user_id) = (
       SELECT cm.conversation_id, cm.user_id FROM conversation_members cm
        WHERE cm.conversation_id = p_conv AND cm.left_at IS NULL
        ORDER BY cm.joined_at, cm.user_id
        LIMIT 1);
  END IF;
END;
$$;
--> statement-breakpoint

-- Delete for everyone: the sender, within p_window of sending. The message
-- stays as "This message was deleted"; its text and attachment are gone.
CREATE FUNCTION app_chat_delete_for_everyone(p_message uuid, p_window interval) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_msg messages%ROWTYPE;
BEGIN
  SELECT * INTO v_msg FROM messages m WHERE m.id = p_message;
  IF v_msg.id IS NULL
     OR NOT COALESCE(app_chat_window(v_msg.conversation_id) @> v_msg.created_at, false)
     OR v_msg.sender_id IS DISTINCT FROM app_current_user()
     OR v_msg.kind = 'system' THEN
    RAISE EXCEPTION 'no such message' USING ERRCODE = '42501';
  END IF;

  IF v_msg.deleted_for_everyone THEN
    RETURN v_msg.conversation_id;
  END IF;
  IF v_msg.created_at < now() - p_window THEN
    RAISE EXCEPTION 'too late to delete for everyone' USING ERRCODE = 'MM409';
  END IF;

  UPDATE messages
     SET body = NULL, media_id = NULL, deleted_for_everyone = true, deleted_at = now()
   WHERE id = p_message;
  RETURN v_msg.conversation_id;
END;
$$;
--> statement-breakpoint

-- ─── Reading across accounts ────────────────────────────────────────────────

-- Name, username, avatar and last seen of the given people, for those the
-- caller shares a vault or a chat with (and the caller). Nobody else.
CREATE FUNCTION app_chat_people(p_ids uuid[])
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
     AND (u.id = app_current_user() OR app_shares_vault(u.id) OR app_shares_chat(u.id))
$$;
--> statement-breakpoint

-- New chat → people: family (a shared vault), people already chatted with,
-- and one exact verified email/phone match for p_q. p_q NULL = no filter.
CREATE FUNCTION app_chat_contacts(p_q text, p_limit integer)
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
    SELECT theirs.user_id, 2, 'chat'
      FROM conversation_members mine
      JOIN conversation_members theirs ON theirs.conversation_id = mine.conversation_id
     WHERE mine.user_id = app_current_user()
    UNION ALL
    SELECT app_chat_find_user(p_q::citext, p_q), 3, 'contact'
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

-- The chat list: one row per chat the caller is or was in, newest message
-- first, after an optional keyset. The page is chosen first; names, avatars,
-- the last message and the unread count are looked up for that page only.
-- A direct chat appears for the other person once it has a message.
-- p_only: just that chat (the chat screen header), whatever its state.
CREATE FUNCTION app_chat_list(p_before_at timestamptz, p_before_id uuid, p_limit integer, p_only uuid)
  RETURNS TABLE (
    id uuid, kind varchar, title varchar, sort_at timestamptz,
    my_role varchar, left_at timestamptz, muted_until timestamptz,
    other_user_id uuid, other_name varchar, other_deleted boolean,
    avatar_key varchar,
    last_id uuid, last_kind varchar, last_body varchar, last_deleted boolean,
    last_sender_id uuid, last_sender_name varchar, last_meta jsonb, last_at timestamptz,
    unread_count integer
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  WITH page AS (
    SELECT c.id, c.kind, c.title, c.avatar_media_id,
           COALESCE(c.last_message_at, c.created_at) AS sort_at,
           me.role, me.joined_at, me.left_at, me.muted_until, me.last_read_message_id
      FROM conversation_members me
      JOIN conversations c ON c.id = me.conversation_id
     WHERE me.user_id = app_current_user()
       AND (p_only IS NULL OR c.id = p_only)
       AND (p_only IS NOT NULL OR c.kind = 'group' OR c.created_by = me.user_id
            OR c.last_message_at IS NOT NULL)
       AND (p_before_at IS NULL
            OR (COALESCE(c.last_message_at, c.created_at), c.id) < (p_before_at, p_before_id))
     ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id DESC
     LIMIT p_limit
  )
  SELECT p.id, p.kind::varchar, p.title::varchar, p.sort_at,
         p.role::varchar, p.left_at, p.muted_until,
         o.user_id, ou.name::varchar, ou.deleted_at IS NOT NULL,
         COALESCE(gav.storage_key, oav.storage_key)::varchar,
         lm.id, lm.kind::varchar, lm.body::varchar, lm.deleted_for_everyone,
         lm.sender_id, su.name::varchar, lm.meta, lm.created_at,
         un.n::integer
    FROM page p
    LEFT JOIN LATERAL (
      SELECT cm.user_id FROM conversation_members cm
       WHERE p.kind = 'direct' AND cm.conversation_id = p.id
         AND cm.user_id <> app_current_user()
       LIMIT 1
    ) o ON true
    LEFT JOIN users ou ON ou.id = o.user_id
    LEFT JOIN media_assets oav ON oav.id = ou.avatar_media_id AND oav.deleted_at IS NULL
    LEFT JOIN media_assets gav ON gav.id = p.avatar_media_id AND gav.deleted_at IS NULL
    LEFT JOIN LATERAL (
      SELECT m.* FROM messages m
       WHERE m.conversation_id = p.id
         AND m.created_at >= p.joined_at
         AND m.created_at <= COALESCE(p.left_at, 'infinity'::timestamptz)
         AND NOT EXISTS (SELECT 1 FROM message_hidden h
                          WHERE h.message_id = m.id AND h.user_id = app_current_user())
       ORDER BY m.id DESC
       LIMIT 1
    ) lm ON true
    LEFT JOIN users su ON su.id = lm.sender_id
    LEFT JOIN LATERAL (
      SELECT count(*) AS n FROM messages m
       WHERE m.conversation_id = p.id
         AND m.created_at >= p.joined_at
         AND m.created_at <= COALESCE(p.left_at, 'infinity'::timestamptz)
         AND m.kind <> 'system'
         AND m.sender_id IS DISTINCT FROM app_current_user()
         AND (p.last_read_message_id IS NULL OR m.id > p.last_read_message_id)
         AND NOT EXISTS (SELECT 1 FROM message_hidden h
                          WHERE h.message_id = m.id AND h.user_id = app_current_user())
    ) un ON true
   ORDER BY p.sort_at DESC, p.id DESC
$$;
--> statement-breakpoint

-- ─── Grants ─────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION app_chat_window(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_role(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_shares_chat(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_can_reach(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_find_user(citext, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_system_message(uuid, varchar, uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_messages_touch_conversation() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_open_direct(uuid, citext, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_create_group(varchar, uuid[], uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_update_group(uuid, boolean, varchar, boolean, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_add_members(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_remove_member(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_delete_for_everyone(uuid, interval) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_people(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_contacts(text, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_list(timestamptz, uuid, integer, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_window(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_role(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_shares_chat(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_open_direct(uuid, citext, varchar) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_create_group(varchar, uuid[], uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_update_group(uuid, boolean, varchar, boolean, uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_add_members(uuid, uuid[]) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_remove_member(uuid, uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_delete_for_everyone(uuid, interval) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_people(uuid[]) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_contacts(text, integer) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_list(timestamptz, uuid, integer, uuid) TO mm_app;
