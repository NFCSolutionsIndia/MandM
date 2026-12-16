ALTER TABLE "users" ADD COLUMN "about" varchar(139);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "about_updated_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "links" text[];--> statement-breakpoint

-- ─── Backend-41: contact info, media/links/docs, search inside a chat ────────
--
-- Links. ONE extractor, used by the trigger on every insert or change of a
-- message's text and by the backfill below, so old and new messages agree.
-- http(s):// or www. links with a dotted host; trailing punctuation that
-- ends a sentence is not part of the link; each link once, at most 20.
CREATE FUNCTION app_chat_links(p_body text) RETURNS text[]
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT NULLIF(ARRAY(
    SELECT x.u
      FROM (
        SELECT regexp_replace(t.m[1], '[.,;:!?)\]}''"]+$', '') AS u, t.ord
          FROM regexp_matches(COALESCE(p_body, ''), '((?:https?://|www\.)[^\s<>"'']+)', 'gi')
               WITH ORDINALITY AS t(m, ord)
      ) x
     WHERE x.u ~* '^(https?://|www\.)[^/?#\s]+\.[a-z]{2,}'
     GROUP BY x.u
     ORDER BY min(x.ord)
     LIMIT 20
  ), '{}'::text[])
$$;
--> statement-breakpoint

-- Text messages only: a photo caption is not in the Links tab. Delete for
-- everyone sets body to NULL, which clears the links with it.
CREATE FUNCTION app_messages_links() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.links := CASE WHEN NEW.kind = 'text' THEN app_chat_links(NEW.body) END;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER trg_messages_links
  BEFORE INSERT OR UPDATE OF body ON messages
  FOR EACH ROW EXECUTE FUNCTION app_messages_links();
--> statement-breakpoint

-- Backfill. Only rows that can hold a link are touched; the filter is the
-- cheap part of the extractor.
UPDATE messages
   SET links = app_chat_links(body)
 WHERE kind = 'text' AND body ~* '(https?://|www\.)';
--> statement-breakpoint

-- Each tab reads one chat newest first and stops after a page.
CREATE INDEX ix_messages_media ON messages (conversation_id, id) WHERE media_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX ix_messages_links ON messages (conversation_id, id) WHERE links IS NOT NULL;
--> statement-breakpoint

-- Search inside a chat: ILIKE '%q%' through trigrams. Built inside the
-- migration (no CONCURRENTLY in a transaction): time it on a copy of staging.
CREATE INDEX ix_messages_body_trgm ON messages USING gin (body gin_trgm_ops)
  WHERE body IS NOT NULL;
--> statement-breakpoint

-- The other person of a direct chat the caller is or was in, for the contact
-- info screen. About and last seen follow the presence rule: only people who
-- share a chat with the caller, which being in this chat proves. A deleted
-- account shows nothing but that it was deleted.
CREATE FUNCTION app_chat_contact(p_conv uuid)
  RETURNS TABLE (user_id uuid, name varchar, username varchar, avatar_key varchar,
                 avatar_thumb_key varchar, about varchar, about_updated_at timestamptz,
                 last_seen_at timestamptz, deleted boolean, relation varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT u.id,
         u.name::varchar,
         u.username::varchar,
         CASE WHEN u.deleted_at IS NULL THEN av.storage_key END::varchar,
         CASE WHEN u.deleted_at IS NULL THEN av.thumb_key END::varchar,
         CASE WHEN u.deleted_at IS NULL THEN u.about END::varchar,
         CASE WHEN u.deleted_at IS NULL THEN u.about_updated_at END,
         CASE WHEN u.deleted_at IS NULL THEN u.last_seen_at END,
         u.deleted_at IS NOT NULL,
         app_chat_relation(u.id)
    FROM conversations c
    JOIN conversation_members me ON me.conversation_id = c.id AND me.user_id = app_current_user()
    JOIN conversation_members o ON o.conversation_id = c.id AND o.user_id <> app_current_user()
    JOIN users u ON u.id = o.user_id
    LEFT JOIN media_assets av ON av.id = u.avatar_media_id AND av.deleted_at IS NULL
   WHERE c.id = p_conv
     AND c.kind = 'direct'
$$;
--> statement-breakpoint

-- Groups both the caller and p_user are in now, most recently active first.
CREATE FUNCTION app_chat_common_groups(p_user uuid)
  RETURNS TABLE (id uuid, title varchar, avatar_key varchar, member_count integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT c.id, c.title::varchar, av.storage_key::varchar,
         (SELECT count(*)::integer FROM conversation_members x
           WHERE x.conversation_id = c.id AND x.left_at IS NULL)
    FROM conversations c
    JOIN conversation_members me ON me.conversation_id = c.id
     AND me.user_id = app_current_user() AND me.left_at IS NULL
    JOIN conversation_members o ON o.conversation_id = c.id
     AND o.user_id = p_user AND o.left_at IS NULL
    LEFT JOIN media_assets av ON av.id = c.avatar_media_id AND av.deleted_at IS NULL
   WHERE c.kind = 'group'
   ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC
   LIMIT 50
$$;
--> statement-breakpoint

-- Search inside a chat. Two things keep it fast on a long chat:
-- - the caller's window is looked up ONCE and compared as a range, instead of
--   the row policy calling app_chat_window() for every row scanned (about a
--   second for 50,000 messages);
-- - the query is planned for the actual words each time (EXECUTE): a rare
--   word goes through the trigram index, a common one walks the chat newest
--   first and stops after a page. A plan made once for any word took 2.5 s
--   for a word in every message.
-- Same rules as the policy: messages of the caller's window in a chat they
-- are or were in, minus "delete for me" and "delete for everyone".
CREATE FUNCTION app_chat_search(p_conv uuid, p_pattern text, p_before uuid, p_limit integer)
  RETURNS TABLE (id uuid, body varchar, sender_id uuid, created_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_window tstzrange := app_chat_window(p_conv);
BEGIN
  IF v_window IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY EXECUTE
    'SELECT m.id, m.body::varchar, m.sender_id, m.created_at
       FROM messages m
      WHERE m.conversation_id = $1
        AND $2 @> m.created_at
        AND m.kind IN (''text'', ''photo'', ''video'')
        AND m.body ILIKE $3
        AND NOT m.deleted_for_everyone
        AND ($4 IS NULL OR m.id < $4)
        AND NOT EXISTS (SELECT 1 FROM message_hidden h
                         WHERE h.message_id = m.id AND h.user_id = $5)
      ORDER BY m.id DESC
      LIMIT $6'
    USING p_conv, v_window, p_pattern, p_before, app_current_user(), LEAST(GREATEST(p_limit, 1), 101);
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_chat_search(uuid, text, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_search(uuid, text, uuid, integer) TO mm_app;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_links(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_messages_links() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_contact(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_common_groups(uuid) FROM PUBLIC;
--> statement-breakpoint
-- The trigger runs as whoever inserts: the API and, for system messages, the
-- SECURITY DEFINER chat functions (owner). Both need the extractor.
GRANT EXECUTE ON FUNCTION app_chat_links(text) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_messages_links() TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_contact(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_common_groups(uuid) TO mm_app;
