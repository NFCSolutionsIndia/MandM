CREATE TABLE "status_audience" (
	"status_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "pk_status_audience" PRIMARY KEY("user_id","status_id")
);
--> statement-breakpoint
ALTER TABLE "status_audience" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "status_mutes" (
	"user_id" uuid NOT NULL,
	"muted_user_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_status_mutes" PRIMARY KEY("user_id","muted_user_id"),
	CONSTRAINT "ck_status_mutes_not_self" CHECK ("status_mutes"."user_id" <> "status_mutes"."muted_user_id")
);
--> statement-breakpoint
ALTER TABLE "status_mutes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "status_privacy" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"mode" varchar(16) DEFAULT 'contacts' NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_status_privacy_mode" CHECK ("mode" IN ('contacts', 'except', 'only'))
);
--> statement-breakpoint
ALTER TABLE "status_privacy" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "status_privacy_list" (
	"user_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	CONSTRAINT "pk_status_privacy_list" PRIMARY KEY("user_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "status_privacy_list" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statuses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"kind" varchar(16) NOT NULL,
	"media_id" uuid,
	"text" varchar(700),
	"background" varchar(16),
	"font" varchar(16),
	"caption" varchar(700),
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	CONSTRAINT "ck_statuses_kind" CHECK ("kind" IN ('photo', 'video', 'text')),
	CONSTRAINT "ck_statuses_background" CHECK ("background" IN ('teal', 'green', 'blue', 'navy', 'purple', 'plum', 'pink', 'red', 'orange', 'amber', 'brown', 'charcoal')),
	CONSTRAINT "ck_statuses_font" CHECK ("font" IN ('sans', 'serif', 'mono', 'script', 'bold')),
	CONSTRAINT "ck_statuses_shape" CHECK (("statuses"."kind" = 'text' AND "statuses"."text" IS NOT NULL AND "statuses"."media_id" IS NULL AND "statuses"."caption" IS NULL)
       OR ("statuses"."kind" IN ('photo', 'video') AND "statuses"."text" IS NULL AND "statuses"."background" IS NULL AND "statuses"."font" IS NULL)),
	CONSTRAINT "ck_statuses_expiry" CHECK ("statuses"."expires_at" > "statuses"."created_at")
);
--> statement-breakpoint
ALTER TABLE "statuses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "ck_media_purpose";--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "ck_media_owner_by_purpose";--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "intended_status_vault_id" uuid;--> statement-breakpoint
ALTER TABLE "status_audience" ADD CONSTRAINT "status_audience_status_id_statuses_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."statuses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_audience" ADD CONSTRAINT "status_audience_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_mutes" ADD CONSTRAINT "status_mutes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_mutes" ADD CONSTRAINT "status_mutes_muted_user_id_users_id_fk" FOREIGN KEY ("muted_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_privacy" ADD CONSTRAINT "status_privacy_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_privacy_list" ADD CONSTRAINT "status_privacy_list_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_privacy_list" ADD CONSTRAINT "status_privacy_list_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statuses" ADD CONSTRAINT "statuses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statuses" ADD CONSTRAINT "statuses_media_id_media_assets_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_status_audience_status" ON "status_audience" USING btree ("status_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_statuses_client" ON "statuses" USING btree ("user_id","client_id");--> statement-breakpoint
CREATE INDEX "ix_statuses_user_live" ON "statuses" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE INDEX "ix_statuses_media" ON "statuses" USING btree ("media_id") WHERE "statuses"."media_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_statuses_expiry" ON "statuses" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_intended_status_vault_id_vaults_id_fk" FOREIGN KEY ("intended_status_vault_id") REFERENCES "public"."vaults"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_purpose" CHECK ("purpose" IN ('memory', 'reply', 'avatar', 'chat', 'status'));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_owner_by_purpose" CHECK (("media_assets"."purpose" = 'memory' AND "media_assets"."memory_id" IS NOT NULL AND "media_assets"."reply_recipient_id" IS NULL)
       OR ("media_assets"."purpose" = 'reply' AND "media_assets"."reply_recipient_id" IS NOT NULL AND "media_assets"."memory_id" IS NULL)
       OR ("media_assets"."purpose" = 'avatar' AND "media_assets"."memory_id" IS NULL AND "media_assets"."reply_recipient_id" IS NULL)
       OR ("media_assets"."purpose" = 'chat' AND "media_assets"."conversation_id" IS NOT NULL
           AND "media_assets"."memory_id" IS NULL AND "media_assets"."reply_recipient_id" IS NULL)
       OR ("media_assets"."purpose" = 'status' AND "media_assets"."conversation_id" IS NULL
           AND "media_assets"."memory_id" IS NULL AND "media_assets"."reply_recipient_id" IS NULL));--> statement-breakpoint

-- ─── Backend-45: Status (D-20 defaults) ────────────────────────────────────
--
-- Who reads what, all in the policies below:
--   statuses         the author, always; anyone else only while it is live
--                    (not expired, not deleted), when they are in its audience
--                    and there is no block either way (Backend-42).
--   status_audience  a viewer sees only their own rows (the author never needs
--                    them in this release; view counts are Backend-46).
--   privacy, list,   the owner's rows only.
--   mutes
--   media_assets     a Status file on the same rule as its status.
-- The audience is written only by app_status_set_audience(), deletes and the
-- expiry clean-up only by the functions further down.

REVOKE ALL ON statuses, status_audience, status_privacy, status_privacy_list, status_mutes FROM mm_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON statuses TO mm_app;
--> statement-breakpoint
GRANT SELECT ON status_audience TO mm_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON status_privacy, status_privacy_list, status_mutes TO mm_app;
--> statement-breakpoint
REVOKE ALL ON statuses, status_audience, status_privacy, status_privacy_list, status_mutes FROM mm_worker, mm_admin;
--> statement-breakpoint

CREATE POLICY statuses_read ON statuses FOR SELECT
  USING (
    user_id = app_current_user()
    OR (
      deleted_at IS NULL
      AND expires_at > now()
      AND EXISTS (SELECT 1 FROM status_audience sa
                   WHERE sa.status_id = statuses.id AND sa.user_id = app_current_user())
      AND NOT app_chat_blocked(user_id)
    )
  );
--> statement-breakpoint
CREATE POLICY statuses_insert ON statuses FOR INSERT
  WITH CHECK (user_id = app_current_user());
--> statement-breakpoint
CREATE POLICY status_audience_read ON status_audience FOR SELECT
  USING (user_id = app_current_user());
--> statement-breakpoint
CREATE POLICY status_privacy_own ON status_privacy FOR ALL
  USING (user_id = app_current_user()) WITH CHECK (user_id = app_current_user());
--> statement-breakpoint
CREATE POLICY status_privacy_list_own ON status_privacy_list FOR ALL
  USING (user_id = app_current_user()) WITH CHECK (user_id = app_current_user());
--> statement-breakpoint
CREATE POLICY status_mutes_own ON status_mutes FOR ALL
  USING (user_id = app_current_user()) WITH CHECK (user_id = app_current_user());
--> statement-breakpoint

-- Media (0037) gains Status files: the uploader, or whoever can read a status
-- the file is on (the statuses policy decides: audience, live, no block).
DROP POLICY IF EXISTS media_read ON media_assets;
--> statement-breakpoint
CREATE POLICY media_read ON media_assets FOR SELECT
  USING (
    CASE
      WHEN purpose = 'chat' THEN
        owner_id = app_current_user()
        OR EXISTS (SELECT 1 FROM messages m WHERE m.media_id = media_assets.id)
      WHEN purpose = 'status' THEN
        owner_id = app_current_user()
        OR EXISTS (SELECT 1 FROM statuses s WHERE s.media_id = media_assets.id)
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

-- "My contacts" for Status (D-20): family who share a live vault with me,
-- people I am connected with (accepted chat request), and people I have a
-- direct chat with (D-18) — live accounts, no block either way, not me.
CREATE FUNCTION app_status_contacts() RETURNS TABLE (user_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT r.id
    FROM (
      SELECT theirs.user_id AS id
        FROM vault_members mine
        JOIN vault_members theirs ON theirs.vault_id = mine.vault_id
       WHERE mine.user_id = app_current_user() AND mine.revoked_at IS NULL
         AND theirs.revoked_at IS NULL
      UNION ALL
      SELECT CASE WHEN c.user_a = app_current_user() THEN c.user_b ELSE c.user_a END
        FROM chat_connections c
       WHERE app_current_user() IN (c.user_a, c.user_b)
      UNION ALL
      SELECT theirs.user_id
        FROM conversation_members mine
        JOIN conversations cv ON cv.id = mine.conversation_id AND cv.kind = 'direct'
        JOIN conversation_members theirs ON theirs.conversation_id = mine.conversation_id
       WHERE mine.user_id = app_current_user()
    ) r
    JOIN users u ON u.id = r.id AND u.deleted_at IS NULL
   WHERE r.id <> app_current_user()
     AND NOT app_chat_blocked(r.id)
$$;
--> statement-breakpoint

-- Fix the audience of a status I just posted, from my privacy now:
-- contacts → all of them; except → all but the list; only → the list, as far
-- as they are still my contacts. Once only (a retry finds it done).
CREATE FUNCTION app_status_set_audience(p_status uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_mode varchar;
  v_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM statuses s WHERE s.id = p_status AND s.user_id = app_current_user()) THEN
    RAISE EXCEPTION 'no such status' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM status_audience a WHERE a.status_id = p_status) THEN
    SELECT count(*)::integer INTO v_count FROM status_audience a WHERE a.status_id = p_status;
    RETURN v_count;
  END IF;

  SELECT p.mode INTO v_mode FROM status_privacy p WHERE p.user_id = app_current_user();
  v_mode := COALESCE(v_mode, 'contacts');

  INSERT INTO status_audience (status_id, user_id)
  SELECT p_status, c.user_id
    FROM app_status_contacts() c
   WHERE v_mode = 'contacts'
      OR (v_mode = 'except' AND NOT EXISTS (
            SELECT 1 FROM status_privacy_list l
             WHERE l.user_id = app_current_user() AND l.member_id = c.user_id))
      OR (v_mode = 'only' AND EXISTS (
            SELECT 1 FROM status_privacy_list l
             WHERE l.user_id = app_current_user() AND l.member_id = c.user_id))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
--> statement-breakpoint

-- The author deletes a status: gone for everyone now, its file deleted and
-- its bytes no longer counted. Returns the storage keys to remove. Anyone
-- else (or no such status): 42501 → 404.
CREATE FUNCTION app_status_delete(p_status uuid) RETURNS TABLE (storage_key varchar)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_media uuid;
BEGIN
  SELECT s.media_id INTO v_media
    FROM statuses s
   WHERE s.id = p_status AND s.user_id = app_current_user() AND s.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such status' USING ERRCODE = '42501';
  END IF;

  UPDATE statuses SET deleted_at = now() WHERE id = p_status;

  RETURN QUERY
  WITH gone AS (
    UPDATE media_assets a SET deleted_at = now()
     WHERE a.id = v_media AND a.deleted_at IS NULL
    RETURNING a.owner_id, a.bytes, a.storage_key, a.thumb_key, a.poster_key, a.preview_key
  ), quota AS (
    UPDATE users u SET storage_used_bytes = GREATEST(0, u.storage_used_bytes - g.bytes)
      FROM gone g WHERE u.id = g.owner_id
    RETURNING u.id
  )
  SELECT k::varchar FROM gone g,
         unnest(ARRAY[g.storage_key, g.thumb_key, g.poster_key, g.preview_key]) AS k
   WHERE k IS NOT NULL;
END;
$$;
--> statement-breakpoint

-- The worker's status_cleanup (every 15 minutes). D-20: files are deleted at
-- expiry, nothing kept. A Status file goes once no live status uses it (or,
-- never posted, a day after upload); its bytes stop counting. Rows go 30 days
-- after expiry. Returns the storage keys for the worker to remove.
CREATE FUNCTION app_status_cleanup(p_now timestamptz) RETURNS TABLE (storage_key varchar)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT a.id
      FROM media_assets a
     WHERE a.purpose = 'status' AND a.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM statuses s
                        WHERE s.media_id = a.id AND s.deleted_at IS NULL AND s.expires_at > p_now)
       AND (EXISTS (SELECT 1 FROM statuses s WHERE s.media_id = a.id)
            OR a.created_at < p_now - interval '24 hours')
     FOR UPDATE SKIP LOCKED
  ), gone AS (
    UPDATE media_assets a SET deleted_at = now()
      FROM due d WHERE a.id = d.id
    RETURNING a.owner_id, a.bytes, a.storage_key, a.thumb_key, a.poster_key, a.preview_key
  ), quota AS (
    UPDATE users u SET storage_used_bytes = GREATEST(0, u.storage_used_bytes - t.bytes)
      FROM (SELECT g.owner_id, sum(g.bytes)::bigint AS bytes FROM gone g GROUP BY g.owner_id) t
     WHERE u.id = t.owner_id
    RETURNING u.id
  )
  SELECT k::varchar FROM gone g,
         unnest(ARRAY[g.storage_key, g.thumb_key, g.poster_key, g.preview_key]) AS k
   WHERE k IS NOT NULL;

  DELETE FROM statuses s WHERE s.expires_at < p_now - interval '30 days';
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_status_contacts() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_status_set_audience(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_status_delete(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_status_cleanup(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_status_contacts() TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_status_set_audience(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_status_delete(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_status_cleanup(timestamptz) TO mm_worker;
