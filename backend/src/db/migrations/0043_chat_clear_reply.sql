ALTER TABLE "conversation_members" ADD COLUMN "cleared_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "conversation_members" ADD COLUMN "hidden_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "reply_snapshot" jsonb;--> statement-breakpoint

-- ─── Backend-44: clear chat, delete chat, richer quotes, delete many ───────
--
-- New SQLSTATE: MML09 → 409 { code: "must_leave_first" } (delete a group
-- before leaving it).

-- The reading window now starts at "Clear chat" (cleared_at) when that is
-- later than joining. Everything that reads messages goes through it (the
-- messages policy, search, media/links/docs, the cards), so cleared messages
-- are gone for this member everywhere at once. Cleared after leaving a group:
-- an empty window (still "was in it", so the chat itself opens).
CREATE OR REPLACE FUNCTION app_chat_window(p_conv uuid) RETURNS tstzrange
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT CASE
           WHEN cm.cleared_at IS NOT NULL AND cm.cleared_at >= COALESCE(cm.left_at, 'infinity'::timestamptz)
             THEN 'empty'::tstzrange
           ELSE tstzrange(GREATEST(cm.joined_at, COALESCE(cm.cleared_at, cm.joined_at)),
                          COALESCE(cm.left_at, 'infinity'::timestamptz), '[]')
         END
    FROM conversation_members cm
   WHERE cm.conversation_id = p_conv
     AND cm.user_id = app_current_user()
$$;
--> statement-breakpoint

-- The chat list (0036) with the same start for the last message and the
-- unread count, and without chats deleted for me (hidden_at) until a message
-- newer than the delete reaches me. A group I left gets none, so it stays gone.
CREATE OR REPLACE FUNCTION app_chat_list(p_before_at timestamptz, p_before_id uuid, p_limit integer, p_only uuid)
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
           me.role, GREATEST(me.joined_at, COALESCE(me.cleared_at, me.joined_at)) AS joined_at,
           me.left_at, me.muted_until, me.last_read_message_id
      FROM conversation_members me
      JOIN conversations c ON c.id = me.conversation_id
     WHERE me.user_id = app_current_user()
       AND (p_only IS NULL OR c.id = p_only)
       AND (p_only IS NOT NULL OR c.kind = 'group' OR c.created_by = me.user_id
            OR c.last_message_at IS NOT NULL)
       AND (p_only IS NOT NULL OR me.hidden_at IS NULL
            OR EXISTS (SELECT 1 FROM messages hm
                        WHERE hm.conversation_id = c.id
                          AND hm.created_at > me.hidden_at
                          AND hm.created_at <= COALESCE(me.left_at, 'infinity'::timestamptz)))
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

-- "Clear chat" (p_hide false) and "Delete chat" (p_hide true), for the caller
-- only. A group can be deleted only once left (MML09). Returns the time used.
CREATE FUNCTION app_chat_clear(p_conv uuid, p_hide boolean) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_kind varchar;
  v_left timestamptz;
BEGIN
  SELECT c.kind, cm.left_at INTO v_kind, v_left
    FROM conversation_members cm
    JOIN conversations c ON c.id = cm.conversation_id
   WHERE cm.conversation_id = p_conv AND cm.user_id = app_current_user();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such chat' USING ERRCODE = '42501';
  END IF;
  IF p_hide AND v_kind = 'group' AND v_left IS NULL THEN
    RAISE EXCEPTION 'leave the group before deleting it' USING ERRCODE = 'MML09';
  END IF;

  UPDATE conversation_members
     SET cleared_at = now(),
         hidden_at = CASE WHEN p_hide THEN now() ELSE hidden_at END
   WHERE conversation_id = p_conv AND user_id = app_current_user();
  RETURN now();
END;
$$;
--> statement-breakpoint

-- Delete many for everyone. Every id is checked first; if any is not found
-- (or not readable, or a system message), not mine, or past the window,
-- NOTHING is deleted and the reasons come back. Otherwise all are deleted
-- (already-deleted ones count as deleted) with their chat files.
CREATE FUNCTION app_chat_delete_for_everyone(p_messages uuid[], p_window interval)
  RETURNS TABLE (message_id uuid, chat_id uuid, reason varchar)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', x.id,
           'chat', m.conversation_id,
           'reason', CASE
             WHEN m.id IS NULL OR m.kind = 'system'
                  OR NOT COALESCE(app_chat_window(m.conversation_id) @> m.created_at, false) THEN 'not_found'
             WHEN m.sender_id IS DISTINCT FROM app_current_user() THEN 'not_mine'
             WHEN NOT m.deleted_for_everyone AND m.created_at < now() - p_window THEN 'window_passed'
           END) ORDER BY x.ord), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT DISTINCT ON (u.id) u.id, u.ord
            FROM unnest(p_messages) WITH ORDINALITY AS u(id, ord)
           ORDER BY u.id, u.ord) x
    LEFT JOIN messages m ON m.id = x.id;

  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) e WHERE e->>'reason' IS NOT NULL) THEN
    UPDATE media_assets a
       SET deleted_at = now()
      FROM messages m
     WHERE m.id = ANY (p_messages) AND NOT m.deleted_for_everyone
       AND a.id = m.media_id AND a.purpose = 'chat' AND a.deleted_at IS NULL;

    UPDATE messages
       SET body = NULL, media_id = NULL, meta = NULL, deleted_for_everyone = true, deleted_at = now()
     WHERE id = ANY (p_messages) AND NOT deleted_for_everyone;
  END IF;

  RETURN QUERY
    SELECT (e->>'id')::uuid, (e->>'chat')::uuid, (e->>'reason')::varchar
      FROM jsonb_array_elements(v_rows) e;
END;
$$;
--> statement-breakpoint

-- The quote on each reply the caller can read: from the quoted message in the
-- same chat (even one before the caller's window: the replier chose to show
-- it), or from the snapshot of a private reply. deleted follows the original,
-- and a deleted quote shows nothing of it.
CREATE FUNCTION app_chat_reply_quotes(p_messages uuid[])
  RETURNS TABLE (message_id uuid, id uuid, chat_id uuid, sender_id uuid, sender_name varchar,
                 sender_deleted boolean, kind varchar, body varchar, deleted boolean, meta jsonb,
                 media_kind varchar, storage_key varchar, thumb_key varchar, file_name varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT m.id,
         COALESCE(m.reply_to_id, (s.snap->>'id')::uuid),
         (s.snap->>'chatId')::uuid,
         q.sender_id,
         COALESCE(u.name, s.snap->>'senderName')::varchar,
         u.deleted_at IS NOT NULL,
         q.kind::varchar,
         CASE WHEN q.deleted THEN NULL ELSE left(q.body, 200) END::varchar,
         q.deleted,
         CASE WHEN q.deleted THEN NULL ELSE q.meta END,
         CASE WHEN q.deleted THEN NULL ELSE q.media_kind END::varchar,
         CASE WHEN q.deleted THEN NULL ELSE q.storage_key END::varchar,
         CASE WHEN q.deleted THEN NULL ELSE q.thumb_key END::varchar,
         CASE WHEN q.deleted THEN NULL ELSE q.file_name END::varchar
    FROM messages m
    CROSS JOIN LATERAL (SELECT m.reply_snapshot AS snap) s
    LEFT JOIN messages r ON r.id = m.reply_to_id
    LEFT JOIN media_assets a ON a.id = r.media_id AND a.deleted_at IS NULL
    CROSS JOIN LATERAL (
      SELECT COALESCE((s.snap->>'senderId')::uuid, r.sender_id) AS sender_id,
             COALESCE(s.snap->>'kind', r.kind) AS kind,
             CASE WHEN s.snap IS NOT NULL THEN s.snap->>'text' ELSE r.body END AS body,
             COALESCE(r.deleted_for_everyone, true) AS deleted,
             CASE WHEN s.snap IS NOT NULL THEN s.snap->'meta' ELSE r.meta END AS meta,
             CASE WHEN s.snap IS NOT NULL THEN s.snap->>'mediaKind' ELSE a.kind END AS media_kind,
             CASE WHEN s.snap IS NOT NULL THEN s.snap->>'storageKey' ELSE a.storage_key END AS storage_key,
             CASE WHEN s.snap IS NOT NULL THEN s.snap->>'thumbKey'
                  ELSE COALESCE(a.thumb_key, a.poster_key) END AS thumb_key,
             CASE WHEN s.snap IS NOT NULL THEN s.snap->>'fileName' ELSE a.file_name END AS file_name
    ) q
    LEFT JOIN users u ON u.id = q.sender_id
   WHERE m.id = ANY (p_messages)
     AND (m.reply_to_id IS NOT NULL OR m.reply_snapshot IS NOT NULL)
     AND app_chat_window(m.conversation_id) @> m.created_at
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_chat_clear(uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_delete_for_everyone(uuid[], interval) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_reply_quotes(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_clear(uuid, boolean) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_delete_for_everyone(uuid[], interval) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_reply_quotes(uuid[]) TO mm_app;
--> statement-breakpoint
-- Reply privately asks it directly (it says no more than app_chat_relation, already granted).
GRANT EXECUTE ON FUNCTION app_chat_can_reach(uuid) TO mm_app;
