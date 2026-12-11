ALTER TABLE "media_assets" DROP CONSTRAINT "ck_media_purpose";--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "ck_media_owner_by_purpose";--> statement-breakpoint
ALTER TABLE "scheduled_jobs" DROP CONSTRAINT "ck_jobs_kind";--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "intended_chat_id" uuid;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_intended_chat_id_conversations_id_fk" FOREIGN KEY ("intended_chat_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_purpose" CHECK ("purpose" IN ('memory', 'reply', 'avatar', 'chat'));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_owner_by_purpose" CHECK (("media_assets"."purpose" = 'memory' AND "media_assets"."memory_id" IS NOT NULL AND "media_assets"."reply_recipient_id" IS NULL)
       OR ("media_assets"."purpose" = 'reply' AND "media_assets"."reply_recipient_id" IS NOT NULL AND "media_assets"."memory_id" IS NULL)
       OR ("media_assets"."purpose" = 'avatar' AND "media_assets"."memory_id" IS NULL AND "media_assets"."reply_recipient_id" IS NULL)
       OR ("media_assets"."purpose" = 'chat' AND "media_assets"."conversation_id" IS NOT NULL
           AND "media_assets"."memory_id" IS NULL AND "media_assets"."reply_recipient_id" IS NULL));--> statement-breakpoint
ALTER TABLE "scheduled_jobs" ADD CONSTRAINT "ck_jobs_kind" CHECK ("kind" IN ('capsule_delivery', 'on_this_day', 'recap', 'reassurance', 'contact_refresh', 'retention_purge', 'integrity_sweep', 'export_assembly', 'search_index', 'chat_push'));--> statement-breakpoint

-- ═══════════════════════════════════════════════════════════════════════════
--  Chat photos, videos and voice notes, and push (Backend-38). Hand-written.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- A chat file (`purpose = 'chat'`) is stored in the SENDER's own vault, for
-- placement and quota, but the vault does not decide who reads it: the chat
-- does. Its uploader may read it (to send it), and so may anyone who can read
-- a message it is attached to, which `messages_read` (0036) limits to the
-- members whose window covers that message. Another member of the sender's
-- vault who is not in the chat sees nothing, and it never reaches Media Hub,
-- the timeline or search, which all reach media through a memory.

CREATE INDEX "ix_media_conversation" ON "media_assets" USING btree ("conversation_id")
  WHERE "conversation_id" IS NOT NULL;
--> statement-breakpoint

DROP POLICY IF EXISTS media_read ON media_assets;
--> statement-breakpoint
CREATE POLICY media_read ON media_assets FOR SELECT
  USING (
    CASE WHEN purpose = 'chat' THEN
      owner_id = app_current_user()
      OR EXISTS (SELECT 1 FROM messages m WHERE m.media_id = media_assets.id)
    ELSE
      app_vault_role(vault_id) IS NOT NULL
      AND (purpose <> 'avatar' OR owner_id = app_current_user())
      AND (
        reply_recipient_id IS NULL
        OR app_owns_capsule(
             (SELECT r.capsule_id FROM capsule_recipients r WHERE r.id = reply_recipient_id))
      )
    END
  );
--> statement-breakpoint

-- Delete for everyone also takes the attachment away (Backend-38). Same
-- signature and grants as 0036; the only change is the media_assets UPDATE.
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
     SET body = NULL, media_id = NULL, deleted_for_everyone = true, deleted_at = now()
   WHERE id = p_message;

  UPDATE media_assets
     SET deleted_at = now()
   WHERE id = v_msg.media_id AND purpose = 'chat' AND deleted_at IS NULL;

  RETURN v_msg.conversation_id;
END;
$$;
--> statement-breakpoint

-- The API may queue a push for a message it just sent, and nothing else.
CREATE POLICY jobs_insert_chat_push ON scheduled_jobs FOR INSERT
  WITH CHECK (
    kind = 'chat_push'
    AND state = 'pending'
    AND EXISTS (SELECT 1 FROM messages m
                 WHERE m.id = (payload->>'messageId')::uuid
                   AND m.sender_id = app_current_user())
  );
--> statement-breakpoint

-- The worker reads chats to decide who gets a push, as it reads capsules.
CREATE POLICY conversations_worker ON conversations FOR SELECT TO mm_worker USING (true);
--> statement-breakpoint
CREATE POLICY conversation_members_worker ON conversation_members FOR SELECT TO mm_worker USING (true);
--> statement-breakpoint
CREATE POLICY messages_worker ON messages FOR SELECT TO mm_worker USING (true);
--> statement-breakpoint

-- Backend-37: "last seen" for chats. The API calls this when a user's last
-- socket closes (and when they connect), so the chat header can say
-- "last seen 10:42". Only ever the caller's own row, only this one column.
CREATE OR REPLACE FUNCTION app_chat_touch_seen()
RETURNS timestamptz
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE users SET last_seen_at = now()
   WHERE id = app_current_user() AND deleted_at IS NULL
  RETURNING last_seen_at;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_touch_seen() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_touch_seen() TO mm_app;
