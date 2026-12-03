-- ─── The recipient sees what the sender attached (BE-22) ───────────────────
--
-- Hand-written; no schema change. Journal entry added alongside.
--
-- 0016 gave the recipient a way in, but only to the words: each memory came
-- back as id, title, note and date. The photographs, the video of the first
-- steps, the voice note — the things the capsule was mostly made of — were
-- never in the answer, because nothing read `media_assets`.
--
-- This replaces the function with one that also returns, per memory:
--
--   coverMediaId   the asset that represents it, if that asset is still live
--   media[]        every live asset: kind, mime, size, duration, blurhash and
--                  the four storage keys (original, thumb, preview, poster)
--
-- and, once, `fromAvatarKey` for the sender's picture.
--
-- ═══════════════════════════════════════════════════════════════════════════
--  The keys returned here are NOT the response.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- A storage key is an address inside a private bucket. `CapsulesService.open()`
-- swaps every key for a short-lived signed URL and drops the key itself; no
-- key reaches the client. Signing cannot happen in SQL — it needs the storage
-- credentials, which the database must never hold.
--
-- Everything 0016 promised still holds, unchanged: SECURITY DEFINER with the
-- token as the whole credential, nothing opens before `delivered`, the first
-- opening is the one kept, and one flat NULL for every kind of refusal.
--
-- Media order is `sort_order`, then `created_at`, then `id` — the last only so
-- that two assets uploaded in the same millisecond still come back in the same
-- order on every refresh, rather than swapping places in front of the reader.

CREATE OR REPLACE FUNCTION app_open_capsule(p_token_hash varchar(64))
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_recipient uuid;
  v_capsule   uuid;
  v_result    jsonb;
BEGIN
  SELECT r.id, r.capsule_id
    INTO v_recipient, v_capsule
    FROM capsule_recipients r
    JOIN capsules c ON c.id = r.capsule_id
   WHERE r.access_token_hash = p_token_hash
     AND c.state IN ('delivered', 'opened');

  IF v_recipient IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE capsule_recipients
     SET opened_at = COALESCE(opened_at, now())
   WHERE id = v_recipient;

  UPDATE capsules
     SET state = 'opened',
         first_opened_at = COALESCE(first_opened_at, now())
   WHERE id = v_capsule
     AND state = 'delivered';

  SELECT jsonb_build_object(
           'id',            c.id,
           'title',         c.title,
           'note',          c.sender_note,
           'from',          u.name,
           'fromAvatarKey', av.storage_key,
           'unlockAt',      c.unlock_at,
           'deliveredAt',   c.delivered_at,
           'firstOpenedAt', c.first_opened_at,
           'memories',      COALESCE(
             (SELECT jsonb_agg(
                       jsonb_build_object(
                         'id',                m.id,
                         'title',             m.title,
                         'note',              m.note,
                         'occurredAt',        m.occurred_at,
                         'occurredPrecision', m.occurred_precision,
                         -- A cover in the trash is no cover.
                         'coverMediaId',      (SELECT ca.id
                                                 FROM media_assets ca
                                                WHERE ca.id = m.cover_media_id
                                                  AND ca.deleted_at IS NULL),
                         'media',             COALESCE(
                           (SELECT jsonb_agg(
                                     jsonb_build_object(
                                       'id',         a.id,
                                       'kind',       a.kind,
                                       'mime',       a.mime,
                                       'width',      a.width,
                                       'height',     a.height,
                                       'durationMs', a.duration_ms,
                                       'blurhash',   a.blurhash,
                                       'storageKey', a.storage_key,
                                       'thumbKey',   a.thumb_key,
                                       'previewKey', a.preview_key,
                                       'posterKey',  a.poster_key
                                     ) ORDER BY a.sort_order, a.created_at, a.id)
                              FROM media_assets a
                             WHERE a.memory_id = m.id
                               AND a.deleted_at IS NULL),
                           '[]'::jsonb)
                       ) ORDER BY m.occurred_at, m.id)
                FROM capsule_memories cm
                JOIN memories m ON m.id = cm.memory_id
               WHERE cm.capsule_id = c.id),
             '[]'::jsonb)
         )
    INTO v_result
    FROM capsules c
    JOIN users u ON u.id = c.owner_id
    LEFT JOIN media_assets av
           ON av.id = u.avatar_media_id
          AND av.deleted_at IS NULL
   WHERE c.id = v_capsule;

  RETURN v_result;
END;
$$;
--> statement-breakpoint

-- Functions are executable by PUBLIC by default, and 0016 never took that
-- away (ANALYSIS_STAGE_1 S11). The API role is the only caller.
REVOKE ALL ON FUNCTION app_open_capsule(varchar) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_open_capsule(varchar) TO mm_app;
