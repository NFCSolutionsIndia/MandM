CREATE TABLE "message_reactions" (
	"message_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"emoji" varchar(32) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_message_reactions" PRIMARY KEY("message_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "message_reactions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "message_stars" (
	"user_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_message_stars" PRIMARY KEY("user_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "message_stars" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_reactions" ADD CONSTRAINT "message_reactions_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_reactions" ADD CONSTRAINT "message_reactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_stars" ADD CONSTRAINT "message_stars_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_stars" ADD CONSTRAINT "message_stars_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_message_reactions_user" ON "message_reactions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ix_message_stars_list" ON "message_stars" USING btree ("user_id","created_at" DESC NULLS LAST,"message_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ix_message_stars_message" ON "message_stars" USING btree ("message_id");--> statement-breakpoint

-- ─── Backend-54: edit, reactions, stars ────────────────────────────────────

-- Reactions: whoever can read the message sees them (the messages policy
-- decides, through the subquery); only app_chat_react() writes them.
CREATE POLICY message_reactions_read ON message_reactions FOR SELECT
  USING (EXISTS (SELECT 1 FROM messages m WHERE m.id = message_reactions.message_id));
--> statement-breakpoint

-- Stars: my own rows only, and only on a message I can read.
CREATE POLICY message_stars_own ON message_stars FOR ALL
  USING (user_id = app_current_user())
  WITH CHECK (user_id = app_current_user()
              AND EXISTS (SELECT 1 FROM messages m WHERE m.id = message_stars.message_id));
--> statement-breakpoint

REVOKE INSERT, UPDATE, DELETE ON message_reactions FROM mm_app;
--> statement-breakpoint
REVOKE UPDATE ON message_stars FROM mm_app;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON message_reactions, message_stars FROM mm_worker, mm_admin;
--> statement-breakpoint

-- Edit my own message (Backend-54): a text, or the caption of a photo or
-- video, within p_window of sending, while I am still in the chat and there
-- is no block. The same text again changes nothing (changed = false).
-- 42501 not visible (404) · MMN03 not mine (403) · MMX09 deleted (409)
-- MM400 wrong kind (400) · MMR03 left the group (403) · MMB03 blocked (403)
-- MMW09 past the window (409).
CREATE FUNCTION app_chat_edit_message(p_message uuid, p_body varchar, p_window interval)
  RETURNS TABLE (chat_id uuid, changed boolean, edited_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_msg messages%ROWTYPE;
  v_now timestamptz := date_trunc('milliseconds', now());
BEGIN
  SELECT * INTO v_msg FROM messages m WHERE m.id = p_message FOR UPDATE;
  IF v_msg.id IS NULL
     OR NOT COALESCE(app_chat_window(v_msg.conversation_id) @> v_msg.created_at, false)
     OR EXISTS (SELECT 1 FROM message_hidden h WHERE h.message_id = p_message AND h.user_id = app_current_user()) THEN
    RAISE EXCEPTION 'no such message' USING ERRCODE = '42501';
  END IF;
  IF v_msg.sender_id IS DISTINCT FROM app_current_user() THEN
    RAISE EXCEPTION 'You can only edit your own messages' USING ERRCODE = 'MMN03';
  END IF;
  IF v_msg.deleted_for_everyone THEN
    RAISE EXCEPTION 'This message was deleted' USING ERRCODE = 'MMX09';
  END IF;
  IF v_msg.kind NOT IN ('text', 'photo', 'video') THEN
    RAISE EXCEPTION 'body: only a text message or the caption of a photo or video can be edited' USING ERRCODE = 'MM400';
  END IF;
  IF app_chat_role(v_msg.conversation_id) IS NULL THEN
    RAISE EXCEPTION 'You are no longer in this chat' USING ERRCODE = 'MMR03';
  END IF;
  IF app_chat_send_blocked(v_msg.conversation_id) THEN
    RAISE EXCEPTION 'blocked' USING ERRCODE = 'MMB03';
  END IF;
  IF v_msg.created_at < now() - p_window THEN
    RAISE EXCEPTION 'This message can no longer be edited' USING ERRCODE = 'MMW09';
  END IF;

  IF v_msg.body IS NOT DISTINCT FROM p_body THEN
    RETURN QUERY SELECT v_msg.conversation_id, false, v_msg.edited_at;
    RETURN;
  END IF;

  -- The links trigger (0040) re-reads the URLs; search reads body as it is now.
  UPDATE messages SET body = p_body, edited_at = v_now WHERE id = p_message;
  RETURN QUERY SELECT v_msg.conversation_id, true, v_now;
END;
$$;
--> statement-breakpoint

-- React to a message (Backend-54), or take my reaction back (p_emoji NULL).
-- One per person: a new emoji replaces mine. Any message I can read that is
-- not a system line or deleted, while I am in the chat and there is no block.
-- Taking a reaction back from a deleted message is a no-op.
CREATE FUNCTION app_chat_react(p_message uuid, p_emoji varchar) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_msg messages%ROWTYPE;
BEGIN
  SELECT * INTO v_msg FROM messages m WHERE m.id = p_message;
  IF v_msg.id IS NULL
     OR NOT COALESCE(app_chat_window(v_msg.conversation_id) @> v_msg.created_at, false)
     OR EXISTS (SELECT 1 FROM message_hidden h WHERE h.message_id = p_message AND h.user_id = app_current_user()) THEN
    RAISE EXCEPTION 'no such message' USING ERRCODE = '42501';
  END IF;
  IF v_msg.kind = 'system' THEN
    RAISE EXCEPTION 'messageId: a system message takes no reactions' USING ERRCODE = 'MM400';
  END IF;
  IF app_chat_role(v_msg.conversation_id) IS NULL THEN
    RAISE EXCEPTION 'You are no longer in this chat' USING ERRCODE = 'MMR03';
  END IF;
  IF app_chat_send_blocked(v_msg.conversation_id) THEN
    RAISE EXCEPTION 'blocked' USING ERRCODE = 'MMB03';
  END IF;

  IF p_emoji IS NULL THEN
    DELETE FROM message_reactions r WHERE r.message_id = p_message AND r.user_id = app_current_user();
    RETURN v_msg.conversation_id;
  END IF;
  IF v_msg.deleted_for_everyone THEN
    RAISE EXCEPTION 'This message was deleted' USING ERRCODE = 'MMX09';
  END IF;

  INSERT INTO message_reactions (message_id, user_id, emoji, created_at)
  VALUES (p_message, app_current_user(), p_emoji, now())
  ON CONFLICT (message_id, user_id) DO UPDATE
    SET emoji = EXCLUDED.emoji, created_at = EXCLUDED.created_at
    WHERE message_reactions.emoji IS DISTINCT FROM EXCLUDED.emoji;
  RETURN v_msg.conversation_id;
END;
$$;
--> statement-breakpoint

-- A message deleted for everyone takes its reactions and stars with it,
-- whichever function deleted it (single or many, 0042 / 0043).
CREATE FUNCTION app_messages_drop_extras() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM message_reactions WHERE message_id = NEW.id;
  DELETE FROM message_stars WHERE message_id = NEW.id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint

CREATE TRIGGER trg_messages_drop_extras
  AFTER UPDATE OF deleted_for_everyone ON messages
  FOR EACH ROW WHEN (NEW.deleted_for_everyone AND NOT OLD.deleted_for_everyone)
  EXECUTE FUNCTION app_messages_drop_extras();
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_chat_edit_message(uuid, varchar, interval) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_chat_react(uuid, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_messages_drop_extras() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_edit_message(uuid, varchar, interval) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_chat_react(uuid, varchar) TO mm_app;
