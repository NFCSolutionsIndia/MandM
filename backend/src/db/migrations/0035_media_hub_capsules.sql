-- Media Hub: photos and videos received in capsules (Backend-35).
--
-- The Received tab of the Media Hub lists the photos and videos inside the
-- capsules delivered to the signed-in user. Those files live in the SENDER's
-- vault, which the recipient is not a member of, so row-level security hides
-- them, exactly as it hides the capsule itself. Received capsules are read
-- through SECURITY DEFINER functions keyed on the session user (0031, 0033);
-- this is one more, and it returns no more than the capsule viewer already
-- shows the same person (app_open_capsule, 0027): the media of the memories in
-- a delivered or opened capsule whose recipient row is linked to them.
--
--  - Linked recipients only (`capsule_recipients.user_id`, set after delivery
--    by a verified email/phone match or "save to my account", 0031).
--  - Delivered or opened capsules only: never a sealed one before its date.
--  - Memory media only: never an avatar (0034) or a reply attachment (0029).
--  - Not deleted files. A deleted memory still counts, as in the capsule
--    viewer: what was delivered stays delivered.
--  - One row per file even when it arrived in several capsules; the capsule
--    named is the most recently delivered one.
--
-- Paged the same way as GET /media: newest `COALESCE(captured_at,
-- created_at)` first, then id, after an optional keyset. `p_limit` NULL means
-- every row (for the counts). `vault_id` is returned so the API can drop files
-- the caller already sees through a vault they belong to, and show each file
-- once under "All".
--
-- Function only: no table, column or policy changes.

CREATE FUNCTION app_received_media(
  p_kinds     varchar[],
  p_before_at timestamptz,
  p_before_id uuid,
  p_limit     integer
) RETURNS TABLE (
  id            uuid,
  vault_id      uuid,
  kind          varchar,
  storage_key   varchar,
  thumb_key     varchar,
  poster_key    varchar,
  width         integer,
  height        integer,
  duration_ms   integer,
  captured_at   timestamptz,
  created_at    timestamptz,
  memory_id     uuid,
  memory_title  varchar,
  capsule_id    uuid,
  capsule_title varchar
)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT x.id, x.vault_id, x.kind, x.storage_key, x.thumb_key, x.poster_key,
         x.width, x.height, x.duration_ms, x.captured_at, x.created_at,
         x.memory_id, x.memory_title, x.capsule_id, x.capsule_title
    FROM (
      SELECT DISTINCT ON (a.id)
             a.id                    AS id,
             a.vault_id              AS vault_id,
             a.kind::varchar         AS kind,
             a.storage_key::varchar  AS storage_key,
             a.thumb_key::varchar    AS thumb_key,
             a.poster_key::varchar   AS poster_key,
             a.width                 AS width,
             a.height                AS height,
             a.duration_ms           AS duration_ms,
             a.captured_at           AS captured_at,
             a.created_at            AS created_at,
             m.id                    AS memory_id,
             m.title::varchar        AS memory_title,
             c.id                    AS capsule_id,
             c.title::varchar        AS capsule_title
        FROM capsule_recipients r
        JOIN capsules c          ON c.id = r.capsule_id
                                AND c.state IN ('delivered', 'opened')
        JOIN capsule_memories cm ON cm.capsule_id = c.id
        JOIN memories m          ON m.id = cm.memory_id
        JOIN media_assets a      ON a.memory_id = m.id
       WHERE r.user_id = app_current_user()
         AND r.delivered_at IS NOT NULL
         AND a.purpose = 'memory'
         AND a.deleted_at IS NULL
         AND a.kind = ANY (p_kinds)
       ORDER BY a.id, COALESCE(c.delivered_at, r.delivered_at) DESC NULLS LAST, c.id DESC
    ) x
   WHERE p_before_at IS NULL
      OR (COALESCE(x.captured_at, x.created_at), x.id) < (p_before_at, p_before_id)
   ORDER BY COALESCE(x.captured_at, x.created_at) DESC, x.id DESC
   LIMIT p_limit
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_received_media(varchar[], timestamptz, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_received_media(varchar[], timestamptz, uuid, integer) TO mm_app;
