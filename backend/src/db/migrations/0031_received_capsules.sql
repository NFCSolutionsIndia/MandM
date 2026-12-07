ALTER TABLE "capsule_recipients" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "capsule_recipients" ADD CONSTRAINT "capsule_recipients_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_recipient_user" ON "capsule_recipients" USING btree ("user_id") WHERE "capsule_recipients"."user_id" IS NOT NULL;
--> statement-breakpoint

-- ─── Capsules sent to a user who has the app (BE-30, D-16) ──────────────────
--
-- Hand-written below this line; the three statements above are drizzle-kit's.
--
-- A recipient row belongs to a user when, AFTER delivery:
--   · the user's VERIFIED email or VERIFIED phone equals the recipient's, or
--   · the user opens the capsule's link while signed in and saves it.
-- Never before delivery: a sealed capsule is not visible to its recipient,
-- not even its title, by any path.
--
-- ═══════════════════════════════════════════════════════════════════════════
--  No policy is added. The recipient reads through functions.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- A SELECT policy on `capsules` for recipients would also open every
-- sender-side endpoint to them (GET /capsules/{id} lists the OTHER
-- recipients and their addresses). Instead each function below is
-- SECURITY DEFINER, keyed on app_current_user(), and refuses any capsule
-- that is not `delivered` or `opened`.

-- The one user a recipient row matches, or NULL when none or more than one
-- does (an unverified address matches nobody; two accounts sharing a phone
-- number match neither). Internal: no role may call it directly.
CREATE OR REPLACE FUNCTION app_recipient_match_user(p_recipient uuid)
  RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN count(DISTINCT u.id) = 1 THEN min(u.id::text)::uuid END
    FROM capsule_recipients r
    JOIN users u
      ON u.deleted_at IS NULL
     AND (   (r.email IS NOT NULL AND u.email_verified_at IS NOT NULL AND u.email = r.email)
          OR (r.phone IS NOT NULL AND u.phone_verified_at IS NOT NULL AND u.phone = r.phone))
   WHERE r.id = p_recipient
$$;
--> statement-breakpoint

-- The worker, as a capsule turns `delivered`: link every delivered recipient
-- that matches an account, and return the linked ones, for the push (BE-31).
CREATE OR REPLACE FUNCTION app_link_delivered_recipients(p_capsule uuid)
  RETURNS TABLE (recipient_id uuid, user_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM capsules c
                  WHERE c.id = p_capsule AND c.state IN ('delivered', 'opened')) THEN
    RETURN;
  END IF;

  UPDATE capsule_recipients r
     SET user_id = app_recipient_match_user(r.id)
   WHERE r.capsule_id = p_capsule
     AND r.user_id IS NULL
     AND r.delivered_at IS NOT NULL;

  RETURN QUERY
    SELECT r.id, r.user_id
      FROM capsule_recipients r
     WHERE r.capsule_id = p_capsule
       AND r.user_id IS NOT NULL
       AND r.delivered_at IS NOT NULL;
END;
$$;
--> statement-breakpoint

-- The signed-in user, on opening their Received list: link any delivered
-- recipient row that matches their verified email or phone and is not yet
-- linked. Covers an address verified after the capsule arrived.
CREATE OR REPLACE FUNCTION app_claim_received()
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me    uuid := app_current_user();
  v_count integer;
BEGIN
  IF v_me IS NULL THEN
    RETURN 0;
  END IF;

  UPDATE capsule_recipients r
     SET user_id = v_me
    FROM capsules c, users u
   WHERE c.id = r.capsule_id
     AND c.state IN ('delivered', 'opened')
     AND r.delivered_at IS NOT NULL
     AND r.user_id IS NULL
     AND u.id = v_me
     AND (   (r.email IS NOT NULL AND u.email_verified_at IS NOT NULL AND r.email = u.email)
          OR (r.phone IS NOT NULL AND u.phone_verified_at IS NOT NULL AND r.phone = u.phone))
     -- Unambiguous: a number two accounts share links to neither.
     AND app_recipient_match_user(r.id) = v_me;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
--> statement-breakpoint

-- "Save to my account": the signed-in user holds the link. The token is the
-- proof, as for opening, and the capsule must already be delivered.
--   NULL              no such token, or not delivered: the flat 404
--   {capsuleId}       linked to the caller (or already was)
--   {error:'taken'}   already saved by a different account
CREATE OR REPLACE FUNCTION app_claim_recipient_by_token(p_token_hash varchar)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me        uuid := app_current_user();
  v_recipient uuid;
  v_capsule   uuid;
  v_owner     uuid;
BEGIN
  IF v_me IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT r.id, r.capsule_id, r.user_id INTO v_recipient, v_capsule, v_owner
    FROM capsule_recipients r
    JOIN capsules c ON c.id = r.capsule_id
   WHERE r.access_token_hash = p_token_hash
     AND c.state IN ('delivered', 'opened')
     FOR UPDATE OF r;

  IF v_recipient IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_owner IS NOT NULL AND v_owner <> v_me THEN
    RETURN jsonb_build_object('error', 'taken');
  END IF;

  UPDATE capsule_recipients SET user_id = v_me WHERE id = v_recipient;
  RETURN jsonb_build_object('capsuleId', v_capsule);
END;
$$;
--> statement-breakpoint

-- The Received list, newest delivery first, keyset-paged on (delivered, id).
-- One row per capsule even if the user is two of its recipients.
CREATE OR REPLACE FUNCTION app_received_capsules(
  p_before_at timestamptz,
  p_before_id uuid,
  p_limit     integer
) RETURNS TABLE (
  id              uuid,
  title           varchar,
  sender_name     varchar,
  sender_avatar_key varchar,
  delivered_at    timestamptz,
  opened_at       timestamptz
)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT x.id, x.title, x.sender_name, x.sender_avatar_key, x.delivered_at, x.opened_at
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
$$;
--> statement-breakpoint

-- The caller's credential for ONE received capsule: the access-token hash of
-- their recipient row, so opening, replying and attaching reuse the token
-- functions (0027, 0029) unchanged instead of a second copy of each. Only
-- for a row linked to the caller, on a delivered capsule; NULL otherwise.
-- A hash cannot be turned back into a link.
CREATE OR REPLACE FUNCTION app_received_token_hash(p_capsule uuid)
  RETURNS varchar
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT r.access_token_hash::varchar
    FROM capsule_recipients r
    JOIN capsules c ON c.id = r.capsule_id
   WHERE r.capsule_id = p_capsule
     AND r.user_id = app_current_user()
     AND c.state IN ('delivered', 'opened')
   ORDER BY r.created_at, r.id
   LIMIT 1
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_recipient_match_user(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_link_delivered_recipients(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_claim_received() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_claim_recipient_by_token(varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_received_capsules(timestamptz, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_received_token_hash(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_link_delivered_recipients(uuid) TO mm_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_claim_received() TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_claim_recipient_by_token(varchar) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_received_capsules(timestamptz, uuid, integer) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_received_token_hash(uuid) TO mm_app;
