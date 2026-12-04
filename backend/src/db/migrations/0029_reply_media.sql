ALTER TABLE "media_assets" ALTER COLUMN "memory_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "reply_recipient_id" uuid;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "intended_reply_recipient_id" uuid;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_reply_recipient_id_capsule_recipients_id_fk" FOREIGN KEY ("reply_recipient_id") REFERENCES "public"."capsule_recipients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_intended_reply_recipient_id_capsule_recipients_id_fk" FOREIGN KEY ("intended_reply_recipient_id") REFERENCES "public"."capsule_recipients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_media_reply_recipient" ON "media_assets" USING btree ("reply_recipient_id") WHERE "media_assets"."reply_recipient_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_one_owner" CHECK (num_nonnulls("media_assets"."memory_id", "media_assets"."reply_recipient_id") = 1);--> statement-breakpoint

-- ─── A photo or voice note on a reply, uploaded by token (BE-26) ───────────
--
-- Hand-written, appended to the generated columns above.
--
-- The recipient has no account, so no session, so `POST /uploads` and every
-- policy on `media_assets` and `upload_sessions` refuse them. As with opening
-- (0016) and replying (0005), the token is the whole credential and these
-- SECURITY DEFINER functions make the authorisation decision once:
--
--   app_open_upload_start     open an upload session; rate limit and quota
--   app_open_upload_session   where the bytes should be, so the API can check
--   app_open_upload_complete  record the asset once the store confirms it
--   app_post_reply            (replaced) accept a mediaId only from its uploader
--
-- Every one refuses a capsule that is not `delivered` or `opened`, and answers
-- an unknown token with NULL, the same flat answer as everywhere else.
--
-- ═══════════════════════════════════════════════════════════════════════════
--  The file lives in the SENDER's vault, and is billed to the sender.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `owner_id` and `upload_sessions.user_id` are the capsule's owner, and the
-- quota checked and charged is theirs: the recipient has no account to charge.
-- `reply_recipient_id` says which recipient's token made it, which is what
-- lets `app_post_reply` refuse a mediaId uploaded with somebody else's token.
--
-- Object key: vault/<vault>/reply/<recipient>/asset/<asset>/original. Same
-- shape as a memory's key with `reply` in place of `memory`, so the vault
-- prefix still holds everything a family owns and StorageService.assetIdFromKey
-- reads it unchanged.

CREATE OR REPLACE FUNCTION app_open_upload_start(
  p_token_hash varchar,
  p_client_id  uuid,
  p_filename   varchar,
  p_bytes      bigint
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_recipient uuid;
  v_vault     uuid;
  v_owner     uuid;
  v_session   upload_sessions%ROWTYPE;
  v_key       text;
BEGIN
  SELECT r.id, c.vault_id, c.owner_id INTO v_recipient, v_vault, v_owner
    FROM capsule_recipients r
    JOIN capsules c ON c.id = r.capsule_id
   WHERE r.access_token_hash = p_token_hash
     AND c.state IN ('delivered', 'opened');

  IF v_recipient IS NULL THEN
    RETURN NULL;
  END IF;

  -- Resuming: the same client id returns the same session, so a retry after a
  -- dropped connection does not strand bytes under a second key.
  SELECT * INTO v_session
    FROM upload_sessions
   WHERE user_id = v_owner AND client_id = p_client_id;

  IF FOUND THEN
    IF v_session.intended_reply_recipient_id IS DISTINCT FROM v_recipient THEN
      RETURN jsonb_build_object('error', 'conflict');
    END IF;
    RETURN jsonb_build_object(
      'uploadId',   v_session.id,
      'storageKey', v_session.storage_upload_id,
      'bytes',      v_session.bytes_total,
      'status',     v_session.status);
  END IF;

  -- A link is a credential that may have been forwarded. Twenty attachments a
  -- day is generous for a person and useless for anyone filling a bucket.
  IF (SELECT count(*) FROM upload_sessions
       WHERE intended_reply_recipient_id = v_recipient
         AND created_at > now() - interval '1 day') >= 20 THEN
    RETURN jsonb_build_object('error', 'rate_limited');
  END IF;

  IF (SELECT storage_used_bytes + p_bytes > storage_quota_bytes
        FROM users WHERE id = v_owner) THEN
    RETURN jsonb_build_object('error', 'quota');
  END IF;

  v_key := format('vault/%s/reply/%s/asset/%s/original',
                  v_vault, v_recipient, uuid_generate_v7());

  INSERT INTO upload_sessions
    (id, user_id, client_id, intended_reply_recipient_id, filename,
     bytes_total, status, storage_upload_id, expires_at)
  VALUES (uuid_generate_v7(), v_owner, p_client_id, v_recipient, p_filename,
          p_bytes, 'uploading', v_key, now() + interval '24 hours')
  RETURNING * INTO v_session;

  RETURN jsonb_build_object(
    'uploadId',   v_session.id,
    'storageKey', v_key,
    'bytes',      p_bytes,
    'status',     v_session.status);
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_open_upload_session(
  p_token_hash varchar,
  p_upload_id  uuid
) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
           'storageKey', s.storage_upload_id,
           'bytes',      s.bytes_total,
           'status',     s.status)
    FROM upload_sessions s
    JOIN capsule_recipients r ON r.id = s.intended_reply_recipient_id
    JOIN capsules c ON c.id = r.capsule_id
   WHERE s.id = p_upload_id
     AND r.access_token_hash = p_token_hash
     AND c.state IN ('delivered', 'opened');
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_open_upload_complete(
  p_token_hash varchar,
  p_upload_id  uuid,
  p_kind       varchar,
  p_mime       varchar,
  p_bytes      bigint,
  p_etag       varchar
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_recipient uuid;
  v_vault     uuid;
  v_owner     uuid;
  v_session   upload_sessions%ROWTYPE;
  v_asset     uuid;
BEGIN
  SELECT r.id, c.vault_id, c.owner_id INTO v_recipient, v_vault, v_owner
    FROM capsule_recipients r
    JOIN capsules c ON c.id = r.capsule_id
   WHERE r.access_token_hash = p_token_hash
     AND c.state IN ('delivered', 'opened');

  IF v_recipient IS NULL THEN
    RETURN NULL;
  END IF;

  -- Locked, so two confirmations racing cannot both insert and both charge.
  SELECT * INTO v_session
    FROM upload_sessions
   WHERE id = p_upload_id AND intended_reply_recipient_id = v_recipient
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_session.status = 'completed' THEN
    SELECT id INTO v_asset FROM media_assets WHERE storage_key = v_session.storage_upload_id;
    RETURN jsonb_build_object('assetId', v_asset, 'deduplicated', true);
  END IF;

  IF p_bytes > v_session.bytes_total THEN
    RETURN jsonb_build_object('error', 'too_large');
  END IF;

  INSERT INTO media_assets
    (id, memory_id, reply_recipient_id, vault_id, owner_id, kind, mime, bytes,
     storage_key, checksum_sha256, transcode_status)
  VALUES (
    -- The asset id that is already in the key, so key and row agree.
    split_part(v_session.storage_upload_id, '/', 6)::uuid,
    NULL, v_recipient, v_vault, v_owner, p_kind, p_mime, p_bytes,
    v_session.storage_upload_id,
    -- An ETag placeholder the integrity sweep replaces, as for /uploads.
    left(rpad(coalesce(p_etag, ''), 64, '0'), 64),
    'pending')
  RETURNING id INTO v_asset;

  UPDATE upload_sessions
     SET status = 'completed', bytes_received = p_bytes
   WHERE id = v_session.id;

  UPDATE users
     SET storage_used_bytes = storage_used_bytes + p_bytes
   WHERE id = v_owner;

  RETURN jsonb_build_object('assetId', v_asset, 'deduplicated', false);
END;
$$;
--> statement-breakpoint

-- Replaced: a reply's attachment must be one THIS recipient uploaded, live,
-- and not already on another reply. Otherwise a token holder could attach any
-- asset id they learned, including one from the sender's own archive.
CREATE OR REPLACE FUNCTION app_post_reply(
  p_token_hash varchar,
  p_body       text,
  p_media      uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_recipient uuid;
  v_capsule   uuid;
  v_reply     uuid;
BEGIN
  SELECT r.id, r.capsule_id INTO v_recipient, v_capsule
  FROM capsule_recipients r
  JOIN capsules c ON c.id = r.capsule_id
  WHERE r.access_token_hash = p_token_hash
    AND c.state IN ('delivered', 'opened');

  IF v_recipient IS NULL THEN
    RAISE EXCEPTION 'no deliverable capsule for that token'
      USING ERRCODE = '42501';
  END IF;

  IF p_body IS NULL AND p_media IS NULL THEN
    RAISE EXCEPTION 'a reply needs a body or an attachment'
      USING ERRCODE = '23514';
  END IF;

  IF p_media IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM media_assets a
        WHERE a.id = p_media
          AND a.reply_recipient_id = v_recipient
          AND a.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM capsule_replies q WHERE q.media_asset_id = a.id))
  THEN
    RAISE EXCEPTION 'that attachment was not uploaded with this link'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO capsule_replies (id, capsule_id, recipient_id, body, media_asset_id)
  VALUES (uuid_generate_v7(), v_capsule, v_recipient, p_body, p_media)
  RETURNING id INTO v_reply;

  UPDATE capsule_recipients
     SET opened_at = COALESCE(opened_at, now())
   WHERE id = v_recipient;

  UPDATE capsules
     SET first_opened_at = COALESCE(first_opened_at, now()),
         state           = 'opened'
   WHERE id = v_capsule AND state = 'delivered';

  RETURN v_reply;
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_open_upload_start(varchar, uuid, varchar, bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_open_upload_session(varchar, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_open_upload_complete(varchar, uuid, varchar, varchar, bigint, varchar) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_open_upload_start(varchar, uuid, varchar, bigint) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_open_upload_session(varchar, uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_open_upload_complete(varchar, uuid, varchar, varchar, bigint, varchar) TO mm_app;
--> statement-breakpoint

-- Reply attachments are for the sender, like the replies themselves (0028).
-- Without this any vault member could sign a URL for one through
-- GET /media/:id, or pick one as a person's avatar.
DROP POLICY IF EXISTS media_read ON media_assets;
--> statement-breakpoint
CREATE POLICY media_read ON media_assets FOR SELECT
  USING (
    app_vault_role(vault_id) IS NOT NULL
    AND (
      reply_recipient_id IS NULL
      OR app_owns_capsule(
           (SELECT r.capsule_id FROM capsule_recipients r WHERE r.id = reply_recipient_id))
    )
  );
