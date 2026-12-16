ALTER TABLE "media_assets" DROP CONSTRAINT "ck_media_kind";--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "ck_messages_kind";--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "file_name" varchar(255);--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_kind" CHECK ("kind" IN ('image', 'video', 'audio', 'document'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "ck_messages_kind" CHECK ("kind" IN ('text', 'photo', 'video', 'voice', 'system', 'document', 'audio', 'contact', 'location', 'memory'));--> statement-breakpoint

-- ─── Backend-43: memory cards and the shared memory ────────────────────────
--
-- A memory sent in a chat lives in the sender's vault, which the other members
-- usually cannot read. These two functions show it through the message: only
-- to someone who can read the message (its chat window), and only while the
-- memory is still there and its sender is still in its vault. Otherwise the
-- card says unavailable and the full view is 410.

-- The card for each memory message the caller can read (the chat bubble).
CREATE FUNCTION app_chat_memory_cards(p_messages uuid[])
  RETURNS TABLE (message_id uuid, memory_id uuid, available boolean, title varchar,
                 occurred_at timestamptz, media_count integer,
                 cover_kind varchar, cover_key varchar, cover_thumb_key varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT m.id,
         (m.meta->'memory'->>'memoryId')::uuid,
         mem.id IS NOT NULL,
         mem.title,
         mem.occurred_at,
         (SELECT count(*)::integer FROM media_assets a
           WHERE a.memory_id = mem.id AND a.purpose = 'memory' AND a.deleted_at IS NULL),
         cover.kind, cover.storage_key, COALESCE(cover.thumb_key, cover.poster_key)
    FROM messages m
    LEFT JOIN LATERAL (
      SELECT x.id, x.title, x.occurred_at, x.cover_media_id
        FROM memories x
       WHERE x.id = (m.meta->'memory'->>'memoryId')::uuid
         AND x.deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM vault_members vm
                      WHERE vm.vault_id = x.vault_id AND vm.user_id = m.sender_id
                        AND vm.revoked_at IS NULL)
    ) mem ON true
    LEFT JOIN LATERAL (
      SELECT a.kind, a.storage_key, a.thumb_key, a.poster_key
        FROM media_assets a
       WHERE a.memory_id = mem.id AND a.purpose = 'memory' AND a.deleted_at IS NULL
         AND a.kind IN ('image', 'video')
       ORDER BY (a.id = mem.cover_media_id) DESC, a.sort_order, a.id
       LIMIT 1
    ) cover ON true
   WHERE m.id = ANY(p_messages)
     AND m.kind = 'memory'
     AND NOT m.deleted_for_everyone
     AND app_chat_window(m.conversation_id) @> m.created_at
$$;
--> statement-breakpoint

-- GET /messages/{id}/memory. No row: not a memory message the caller can read
-- (404). available = false: deleted, the sender left the vault, or the message
-- was deleted for everyone (410).
CREATE FUNCTION app_chat_shared_memory(p_message uuid)
  RETURNS TABLE (available boolean, memory_id uuid, title varchar, occurred_at timestamptz,
                 note text, vault_name varchar, cover_media_id uuid, media jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT mem.id IS NOT NULL,
         mem.id, mem.title, mem.occurred_at, mem.note, v.name, mem.cover_media_id,
         CASE WHEN mem.id IS NULL THEN '[]'::jsonb ELSE COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'id', a.id, 'kind', a.kind, 'storageKey', a.storage_key,
                    'thumbKey', COALESCE(a.thumb_key, a.poster_key),
                    'width', a.width, 'height', a.height, 'durationMs', a.duration_ms)
                  ORDER BY a.sort_order, a.id)
             FROM media_assets a
            WHERE a.memory_id = mem.id AND a.purpose = 'memory' AND a.deleted_at IS NULL
         ), '[]'::jsonb) END
    FROM messages m
    LEFT JOIN LATERAL (
      SELECT x.id, x.vault_id, x.title, x.occurred_at, x.note, x.cover_media_id
        FROM memories x
       WHERE NOT m.deleted_for_everyone
         AND x.id = (m.meta->'memory'->>'memoryId')::uuid
         AND x.deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM vault_members vm
                      WHERE vm.vault_id = x.vault_id AND vm.user_id = m.sender_id
                        AND vm.revoked_at IS NULL)
    ) mem ON true
    LEFT JOIN vaults v ON v.id = mem.vault_id
   WHERE m.id = p_message
     AND m.kind = 'memory'
     AND app_chat_window(m.conversation_id) @> m.created_at
$$;
--> statement-breakpoint

-- A MandM user shared as a contact card: who they are and how the READER
-- relates to them (family | connected | requested | incoming | none | self), so
-- the app shows Message or Request. Through the message, so a reader who does
-- not know them still sees the card; no photo when they blocked the reader.
CREATE FUNCTION app_chat_contact_cards(p_messages uuid[])
  RETURNS TABLE (message_id uuid, user_id uuid, name varchar, username varchar,
                 avatar_key varchar, deleted boolean, relation varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT m.id, u.id,
         CASE WHEN u.deleted_at IS NULL THEN u.name END::varchar,
         CASE WHEN u.deleted_at IS NULL THEN u.username END::varchar,
         CASE WHEN u.deleted_at IS NULL AND NOT app_chat_blocked_me(u.id) THEN av.storage_key END::varchar,
         u.deleted_at IS NOT NULL,
         CASE WHEN u.id = app_current_user() THEN 'self' ELSE app_chat_relation(u.id) END::varchar
    FROM messages m
    JOIN users u ON u.id = (m.meta->'contact'->>'userId')::uuid
    LEFT JOIN media_assets av ON av.id = u.avatar_media_id AND av.deleted_at IS NULL
   WHERE m.id = ANY(p_messages)
     AND m.kind = 'contact'
     AND NOT m.deleted_for_everyone
     AND app_chat_window(m.conversation_id) @> m.created_at
$$;
--> statement-breakpoint

-- Delete for everyone (0037) now also drops the card: a contact, location or
-- memory link goes with the message, as a file does.
CREATE OR REPLACE FUNCTION app_chat_delete_for_everyone(p_message uuid, p_window interval) RETURNS uuid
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
     SET body = NULL, media_id = NULL, meta = NULL, deleted_for_everyone = true, deleted_at = now()
   WHERE id = p_message;

  UPDATE media_assets
     SET deleted_at = now()
   WHERE id = v_msg.media_id AND purpose = 'chat' AND deleted_at IS NULL;

  RETURN v_msg.conversation_id;
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_chat_memory_cards(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_shared_memory(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_contact_cards(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_memory_cards(uuid[]) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_shared_memory(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_contact_cards(uuid[]) TO mm_app;
