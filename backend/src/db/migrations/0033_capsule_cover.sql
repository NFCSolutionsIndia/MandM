ALTER TABLE "capsules" ADD COLUMN "cover_media_id" uuid;--> statement-breakpoint
ALTER TABLE "capsules" ADD CONSTRAINT "capsules_cover_media_id_media_assets_id_fk" FOREIGN KEY ("cover_media_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint

-- ─── Backend-32: a capsule's cover photo ─────────────────────────────────────
--
-- Hand-written below this line; the two statements above are drizzle-kit's.
--
-- `capsule_freeze()` (0005) is NOT replaced. It names the columns it guards
-- (title, note, unlock kind/at/zone, vault, owner) and lets everything else
-- through, so `cover_media_id` may already change after sealing, which is the
-- intent: the cover is presentation, not the message. The recipient's open
-- page and `app_open_capsule()` do not read it.
--
-- "Must be media from a memory in the capsule" is checked by the API on
-- PATCH. A memory can later leave a draft capsule, so the read side does not
-- trust the column either: a cover that is no longer in the capsule is
-- skipped, and the fallback is used instead.

-- The cover to show for one capsule, as storage keys (the API signs them):
--
--   1. the chosen cover, if it is still an image or video in the capsule
--   2. else the earliest memory in the capsule (occurred_at, id) that has a
--      picture, and within it the memory's own cover, else its first item:
--      the same rule search uses for a memory's thumbnail
--
-- Audio is never a cover. Deleted memories and assets are skipped.
--
-- SECURITY INVOKER on purpose: called by the API it reads through the
-- caller's row-level security, so it can show nobody a picture they could
-- not already see. `app_received_capsules()` below calls it from a
-- SECURITY DEFINER body, where it runs as the definer like the rest of that
-- function. Plain SQL and STABLE, so the planner can inline it.
CREATE OR REPLACE FUNCTION app_capsule_cover(p_capsule uuid)
  RETURNS TABLE (
    media_id    uuid,
    kind        varchar,
    storage_key varchar,
    thumb_key   varchar,
    poster_key  varchar
  )
  LANGUAGE sql STABLE
AS $$
  SELECT a.id, a.kind::varchar, a.storage_key::varchar,
         a.thumb_key::varchar, a.poster_key::varchar
    FROM capsules c
    JOIN capsule_memories cm ON cm.capsule_id = c.id
    JOIN memories m ON m.id = cm.memory_id AND m.deleted_at IS NULL
    JOIN media_assets a ON a.memory_id = m.id
                       AND a.deleted_at IS NULL
                       AND a.kind IN ('image', 'video')
   WHERE c.id = p_capsule
   ORDER BY (a.id = c.cover_media_id) IS TRUE DESC,
            m.occurred_at, m.id,
            (a.id = m.cover_media_id) IS TRUE DESC,
            a.sort_order, a.id
   LIMIT 1
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_capsule_cover(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_capsule_cover(uuid) TO mm_app;
--> statement-breakpoint

-- The Received list (BE-30, 0031) gets the cover too. Its return type
-- changes, which CREATE OR REPLACE cannot do, so it is dropped and created
-- again with the same body plus two columns, and its grant restated.
DROP FUNCTION IF EXISTS app_received_capsules(timestamptz, uuid, integer);
--> statement-breakpoint

CREATE FUNCTION app_received_capsules(
  p_before_at timestamptz,
  p_before_id uuid,
  p_limit     integer
) RETURNS TABLE (
  id                uuid,
  title             varchar,
  sender_name       varchar,
  sender_avatar_key varchar,
  delivered_at      timestamptz,
  opened_at         timestamptz,
  cover_kind        varchar,
  cover_key         varchar,
  cover_thumb_key   varchar,
  cover_poster_key  varchar
)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  -- The page first, then a cover for each row on it, not for every capsule
  -- the user has ever received.
  SELECT p.id, p.title, p.sender_name, p.sender_avatar_key, p.delivered_at, p.opened_at,
         cv.kind, cv.storage_key, cv.thumb_key, cv.poster_key
    FROM (
      SELECT x.*
        FROM (
          SELECT DISTINCT ON (c.id)
                 c.id, c.title::varchar AS title, u.name::varchar AS sender_name,
                 av.storage_key::varchar AS sender_avatar_key,
                 COALESCE(c.delivered_at, r.delivered_at) AS delivered_at,
                 r.opened_at
            FROM capsule_recipients r
            JOIN capsules c ON c.id = r.capsule_id
            JOIN users u ON u.id = c.owner_id
            LEFT JOIN media_assets av ON av.id = u.avatar_media_id AND av.deleted_at IS NULL
           WHERE r.user_id = app_current_user()
             AND c.state IN ('delivered', 'opened')
           ORDER BY c.id, r.opened_at NULLS LAST
        ) x
       WHERE p_before_at IS NULL
          OR (x.delivered_at, x.id) < (p_before_at, p_before_id)
       ORDER BY x.delivered_at DESC, x.id DESC
       LIMIT p_limit
    ) p
    LEFT JOIN LATERAL app_capsule_cover(p.id) cv ON true
   ORDER BY p.delivered_at DESC, p.id DESC
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_received_capsules(timestamptz, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_received_capsules(timestamptz, uuid, integer) TO mm_app;
