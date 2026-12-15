-- ═══════════════════════════════════════════════════════════════════════════
--  Media Hub at scale (Backend-34/35, migration slot 11).
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Measured with 10,000 photos and videos in one vault (test/media-hub.e2e):
-- the first page took ~400 ms, because the query read every file of the
-- vault, asked the row policies (app_vault_role) about each one and about its
-- memory, and only then kept the newest 61.
--
-- 1. An index in the Media Hub's own order, per vault. The page query reads
--    each of the caller's vaults newest-first and stops after one page, so the
--    policies are asked about a page of rows, not the whole vault.
-- 2. The summary counts every file, so it cannot stop early; it counts through
--    a function that applies the same rules ONCE per vault instead of per row.

CREATE INDEX ix_media_hub
  ON media_assets (vault_id, (COALESCE(captured_at, created_at)) DESC, id DESC)
  WHERE purpose = 'memory' AND deleted_at IS NULL;
--> statement-breakpoint

-- Photos and videos of live memories in the caller's live vaults: the vault
-- side of GET /media/summary. The rule is the media_read and memories_read
-- policies' (app_vault_role), checked per vault. p_sent: only memories the
-- caller sent in a delivered capsule (Backend-35 "Sent").
CREATE FUNCTION app_media_hub_count(p_sent boolean)
  RETURNS TABLE (photos bigint, videos bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  WITH mine AS (
    SELECT vm.vault_id
      FROM vault_members vm
     WHERE vm.user_id = app_current_user()
       AND vm.revoked_at IS NULL
       AND app_vault_role(vm.vault_id) IS NOT NULL
  )
  SELECT count(*) FILTER (WHERE a.kind = 'image'),
         count(*) FILTER (WHERE a.kind = 'video')
    FROM media_assets a
    JOIN memories m ON m.id = a.memory_id AND m.deleted_at IS NULL
   WHERE a.vault_id IN (SELECT vault_id FROM mine)
     AND m.vault_id IN (SELECT vault_id FROM mine)
     AND a.purpose = 'memory'
     AND a.deleted_at IS NULL
     AND a.kind IN ('image', 'video')
     AND (NOT p_sent OR EXISTS (
           SELECT 1 FROM capsule_memories cm
             JOIN capsules c ON c.id = cm.capsule_id
            WHERE cm.memory_id = m.id
              AND c.owner_id = app_current_user()
              AND c.state IN ('delivered', 'opened')))
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_media_hub_count(boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_media_hub_count(boolean) TO mm_app;
