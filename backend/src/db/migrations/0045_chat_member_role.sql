-- ─── Backend-47: make / dismiss group admin; member relations; user profile ──
--
-- Functions only, no table change. Everything that writes or reads across
-- people goes through SECURITY DEFINER functions, like 0036/0038/0041.
--
-- Errors (src/chats/chats.errors.ts): 42501 → 404, MM400 → 400, MM403 → 403,
-- MM409 → 409.

-- Make someone an admin of a group, or dismiss them (yourself included).
-- Returns false, and writes nothing, when the role is already p_role.
-- The conversation row is locked first so two admins dismissing each other at
-- the same moment cannot leave the group without one.
CREATE FUNCTION app_chat_set_role(p_conv uuid, p_user uuid, p_role varchar) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_kind    varchar;
  v_role    varchar;
  v_current varchar;
BEGIN
  IF p_role IS NULL OR p_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'role must be admin or member' USING ERRCODE = 'MM400';
  END IF;

  SELECT c.kind INTO v_kind FROM conversations c WHERE c.id = p_conv FOR UPDATE;
  v_role := app_chat_role(p_conv);
  IF v_role IS NULL OR v_kind IS NULL THEN
    RAISE EXCEPTION 'no such chat' USING ERRCODE = '42501';
  END IF;
  IF v_kind <> 'group' THEN
    RAISE EXCEPTION 'a direct chat has no admins' USING ERRCODE = 'MM400';
  END IF;
  IF v_role <> 'admin' THEN
    RAISE EXCEPTION 'only an admin can change roles' USING ERRCODE = 'MM403';
  END IF;

  SELECT cm.role::varchar INTO v_current
    FROM conversation_members cm
   WHERE cm.conversation_id = p_conv AND cm.user_id = p_user AND cm.left_at IS NULL;
  IF v_current IS NULL THEN
    RAISE EXCEPTION 'not in this group' USING ERRCODE = '42501';
  END IF;
  IF v_current = p_role THEN
    RETURN false;
  END IF;

  IF p_role = 'member' AND NOT EXISTS (
       SELECT 1 FROM conversation_members cm
        WHERE cm.conversation_id = p_conv AND cm.left_at IS NULL
          AND cm.role = 'admin' AND cm.user_id <> p_user) THEN
    RAISE EXCEPTION 'a group needs an admin' USING ERRCODE = 'MM409';
  END IF;

  UPDATE conversation_members
     SET role = p_role
   WHERE conversation_id = p_conv AND user_id = p_user AND left_at IS NULL;

  PERFORM app_chat_system_message(
    p_conv,
    CASE WHEN p_role = 'admin' THEN 'made_admin' ELSE 'dismissed_admin' END,
    ARRAY[p_user]);
  RETURN true;
END;
$$;
--> statement-breakpoint

-- GET /chats/{id}: each current member's relation to the caller (for the
-- Message / Request button), our direct chat with them, and their About.
-- The caller is "self". A block either way, or a deleted account: relation
-- "none" and no About. Only for someone who is or was in the chat.
CREATE FUNCTION app_chat_member_relations(p_conv uuid)
  RETURNS TABLE (user_id uuid, relation varchar, direct_chat_id uuid, about varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT x.user_id,
         CASE WHEN x.is_me THEN 'self'
              WHEN NOT x.visible THEN 'none'
              ELSE app_chat_relation(x.user_id) END::varchar,
         CASE WHEN NOT x.is_me THEN d.id END,
         CASE WHEN x.is_me OR x.visible THEN x.about END::varchar
    FROM (
      SELECT cm.user_id,
             cm.user_id = app_current_user() AS is_me,
             u.about,
             u.deleted_at IS NULL AND NOT app_chat_blocked(cm.user_id) AS visible
        FROM conversation_members cm
        JOIN users u ON u.id = cm.user_id
       WHERE cm.conversation_id = p_conv
         AND cm.left_at IS NULL
         AND app_chat_window(p_conv) IS NOT NULL
    ) x
    LEFT JOIN conversations d
      ON d.kind = 'direct'
     AND d.direct_key = least(app_current_user()::text, x.user_id::text) || ':'
                        || greatest(app_current_user()::text, x.user_id::text)
$$;
--> statement-breakpoint

-- GET /users/{id}/profile: someone the caller shares a live group, a vault or
-- a direct chat with, or is connected to. Nobody else (and not the caller):
-- no row, so 404. Never email or phone. A block either way, or a deleted
-- account: no photo or About, relation "none" (groups are left out by the API).
CREATE FUNCTION app_user_profile(p_user uuid)
  RETURNS TABLE (id uuid, name varchar, username varchar, avatar_key varchar,
                 avatar_thumb_key varchar, about varchar, deleted boolean,
                 relation varchar, direct_chat_id uuid,
                 blocked_by_me boolean, blocked_by_them boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT x.id,
         x.name::varchar,
         CASE WHEN x.deleted THEN NULL ELSE x.username END::varchar,
         CASE WHEN x.visible THEN av.storage_key END::varchar,
         CASE WHEN x.visible THEN av.thumb_key END::varchar,
         CASE WHEN x.visible THEN x.about END::varchar,
         x.deleted,
         CASE WHEN x.visible THEN app_chat_relation(x.id) ELSE 'none' END::varchar,
         d.id,
         x.by_me,
         x.by_them
    FROM (
      SELECT u.*, u.deleted_at IS NOT NULL AS deleted,
             EXISTS (SELECT 1 FROM user_blocks b
                      WHERE b.blocker_id = app_current_user() AND b.blocked_id = u.id) AS by_me,
             EXISTS (SELECT 1 FROM user_blocks b
                      WHERE b.blocker_id = u.id AND b.blocked_id = app_current_user()) AS by_them,
             u.deleted_at IS NULL AND NOT app_chat_blocked(u.id) AS visible
        FROM users u
       WHERE u.id = p_user
         AND u.id IS DISTINCT FROM app_current_user()
         AND (   app_shares_vault(u.id)
              OR app_chat_connected(u.id)
              OR app_shares_direct_chat(u.id)
              OR EXISTS (SELECT 1
                           FROM conversation_members me
                           JOIN conversations c ON c.id = me.conversation_id AND c.kind = 'group'
                           JOIN conversation_members o ON o.conversation_id = me.conversation_id
                          WHERE me.user_id = app_current_user() AND me.left_at IS NULL
                            AND o.user_id = u.id AND o.left_at IS NULL))
    ) x
    LEFT JOIN media_assets av ON av.id = x.avatar_media_id AND av.deleted_at IS NULL
    LEFT JOIN conversations d
      ON d.kind = 'direct'
     AND d.direct_key = least(app_current_user()::text, x.id::text) || ':'
                        || greatest(app_current_user()::text, x.id::text)
$$;
--> statement-breakpoint

-- ─── Grants ─────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION app_chat_set_role(uuid, uuid, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_member_relations(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_profile(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_set_role(uuid, uuid, varchar) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_member_relations(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_profile(uuid) TO mm_app;
