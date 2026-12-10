-- ─── Backend-33: a person's photo without a memory ──────────────────────────
--
-- Until now every media asset belonged to a memory (or, since 0029, to a
-- reply), so the only way to give a person a photo was to make a memory first.
-- `media_assets.purpose` says what a file is for, and an `avatar` belongs to
-- neither: only to its uploader. Everything that lists or counts media
-- (timeline, search, memory counts, covers) reaches it through a memory, so an
-- avatar appears in none of them without any change there.
--
-- Decision for the database reviewer (the ticket offered a column or a
-- separate table): a column. An avatar is still a stored file with the same
-- key layout, quota, integrity sweep and transcode pipeline as any other; a
-- second table would need a second copy of all of that.
--
-- drizzle-kit wrote the column, the foreign key and the two CHECKs; this file
-- reorders them so existing reply attachments get `purpose = 'reply'` BEFORE
-- the new CHECK is added, and adds the rest by hand.

ALTER TABLE "media_assets" ADD COLUMN "purpose" varchar(16) DEFAULT 'memory' NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "intended_avatar_vault_id" uuid;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_intended_avatar_vault_id_vaults_id_fk" FOREIGN KEY ("intended_avatar_vault_id") REFERENCES "public"."vaults"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- Existing reply attachments (0029) say so. Everything else is a memory file,
-- which the default already says.
UPDATE "media_assets" SET "purpose" = 'reply' WHERE "reply_recipient_id" IS NOT NULL;--> statement-breakpoint

ALTER TABLE "media_assets" DROP CONSTRAINT "ck_media_one_owner";--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_purpose" CHECK ("purpose" IN ('memory', 'reply', 'avatar'));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_owner_by_purpose" CHECK (("media_assets"."purpose" = 'memory' AND "media_assets"."memory_id" IS NOT NULL AND "media_assets"."reply_recipient_id" IS NULL)
       OR ("media_assets"."purpose" = 'reply' AND "media_assets"."reply_recipient_id" IS NOT NULL AND "media_assets"."memory_id" IS NULL)
       OR ("media_assets"."purpose" = 'avatar' AND "media_assets"."memory_id" IS NULL AND "media_assets"."reply_recipient_id" IS NULL));--> statement-breakpoint

-- ─── Reply uploads now say what they are ───────────────────────────────────
--
-- `app_open_upload_complete()` (0029) inserted without a purpose, which the
-- default would now record as 'memory' and the CHECK above would refuse.
-- Same function, same signature and grants; the only change is
-- `purpose = 'reply'` on the INSERT.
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
    (id, memory_id, reply_recipient_id, purpose, vault_id, owner_id, kind, mime, bytes,
     storage_key, checksum_sha256, transcode_status)
  VALUES (
    -- The asset id that is already in the key, so key and row agree.
    split_part(v_session.storage_upload_id, '/', 6)::uuid,
    NULL, v_recipient, 'reply', v_vault, v_owner, p_kind, p_mime, p_bytes,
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

-- ─── Who may see an avatar ─────────────────────────────────────────────────
--
-- A person's record (`members`) is private to its owner, so their photo is
-- too: an avatar file is readable by its uploader only, not by everyone in
-- the vault it is stored in. Otherwise a co-member of a shared vault could
-- sign a URL for it through GET /media/:id/url, or set it on their own
-- person. The reply rule from 0029 is kept as it was.
--
-- SECURITY DEFINER readers (the open page, the Received list) are unaffected:
-- they do not go through this policy.
DROP POLICY IF EXISTS media_read ON media_assets;
--> statement-breakpoint
CREATE POLICY media_read ON media_assets FOR SELECT
  USING (
    app_vault_role(vault_id) IS NOT NULL
    AND (purpose <> 'avatar' OR owner_id = app_current_user())
    AND (
      reply_recipient_id IS NULL
      OR app_owns_capsule(
           (SELECT r.capsule_id FROM capsule_recipients r WHERE r.id = reply_recipient_id))
    )
  );
