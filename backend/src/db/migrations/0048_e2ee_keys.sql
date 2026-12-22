CREATE TABLE "e2ee_devices" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"device_id" varchar(64) NOT NULL,
	"identity_key" varchar(64) NOT NULL,
	"signing_key" varchar(64) NOT NULL,
	"signature" varchar(128) NOT NULL,
	"fallback_key_id" varchar(64) NOT NULL,
	"fallback_key" varchar(64) NOT NULL,
	"fallback_signature" varchar(128) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"keys_changed_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_e2ee_devices_device_id" CHECK ("e2ee_devices"."device_id" ~ '^[A-Za-z0-9_-]{1,64}$')
);
--> statement-breakpoint
ALTER TABLE "e2ee_devices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "e2ee_one_time_keys" (
	"user_id" uuid NOT NULL,
	"key_id" varchar(64) NOT NULL,
	"key" varchar(64) NOT NULL,
	"signature" varchar(128) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_e2ee_one_time_keys" PRIMARY KEY("user_id","key_id")
);
--> statement-breakpoint
ALTER TABLE "e2ee_one_time_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "e2ee_devices" ADD CONSTRAINT "e2ee_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e2ee_one_time_keys" ADD CONSTRAINT "e2ee_one_time_keys_user_id_e2ee_devices_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."e2ee_devices"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_e2ee_one_time_keys_claim" ON "e2ee_one_time_keys" USING btree ("user_id","created_at");--> statement-breakpoint
-- ─── Backend-51: E2EE key directory (D-24, vodozemac Olm) ──────────────────
--
-- Public keys only. Who may use whose keys: someone I may message (D-19:
-- family, connected, a direct chat) or someone I share a chat with now, and
-- never with a block either way.
--
-- No table grants: the owner writes and reads their own row, and everyone
-- else reads only through app_e2ee_claim() (each one-time key handed out
-- once, then deleted) and app_e2ee_keys() (identity keys, for the security
-- code). Signatures are checked by the API before these functions run
-- (PostgreSQL has no Ed25519); the formats are in Docs/development/E2EE_KEYS.md.
--
-- Errors (src/chats/chats.errors.ts): 42501 → 404, MM400 → 400, MM403 → 403,
-- MMB03 → 403 chat_blocked, MMD09 → 409 device_mismatch, MMK09 → 409 key_id_taken.
REVOKE ALL ON e2ee_devices, e2ee_one_time_keys FROM mm_app, mm_worker, mm_admin;
--> statement-breakpoint

-- May the caller use p_user's keys? A live account that is not the caller,
-- no block either way, and D-19 reach or a chat both are in now.
CREATE FUNCTION app_e2ee_may_use(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT app_chat_user_live(p_user)
     AND NOT app_chat_blocked(p_user)
     AND (app_chat_can_reach(p_user)
          OR EXISTS (SELECT 1
                       FROM conversation_members mine
                       JOIN conversation_members theirs
                         ON theirs.conversation_id = mine.conversation_id
                      WHERE mine.user_id = app_current_user() AND mine.left_at IS NULL
                        AND theirs.user_id = p_user AND theirs.left_at IS NULL))
$$;
--> statement-breakpoint

-- PUT /e2ee/keys, signatures already checked. One device per account:
--   no keys yet            → stored; first_keys
--   same device and keys   → signature and fallback key updated (rotation); nothing changed
--   another device, or new identity keys → replaced, the old one-time keys
--                            deleted, keys_changed_at now (contacts are told)
CREATE FUNCTION app_e2ee_put_keys(
  p_device varchar, p_identity varchar, p_signing varchar, p_signature varchar,
  p_fallback_id varchar, p_fallback varchar, p_fallback_signature varchar)
  RETURNS TABLE (changed boolean, first_keys boolean, keys_changed_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_me  uuid := app_current_user();
  v_old e2ee_devices%ROWTYPE;
  -- The column keeps milliseconds: answer with exactly what it stores.
  v_now timestamptz := date_trunc('milliseconds', now());
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'no user' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_old FROM e2ee_devices d WHERE d.user_id = v_me FOR UPDATE;

  IF v_old.user_id IS NULL THEN
    INSERT INTO e2ee_devices (user_id, device_id, identity_key, signing_key, signature,
                              fallback_key_id, fallback_key, fallback_signature,
                              created_at, updated_at, keys_changed_at)
    VALUES (v_me, p_device, p_identity, p_signing, p_signature,
            p_fallback_id, p_fallback, p_fallback_signature, v_now, v_now, v_now);
    RETURN QUERY SELECT true, true, v_now;
    RETURN;
  END IF;

  IF v_old.device_id = p_device AND v_old.identity_key = p_identity AND v_old.signing_key = p_signing THEN
    UPDATE e2ee_devices d
       SET signature = p_signature, fallback_key_id = p_fallback_id, fallback_key = p_fallback,
           fallback_signature = p_fallback_signature, updated_at = v_now
     WHERE d.user_id = v_me;
    RETURN QUERY SELECT false, false, v_old.keys_changed_at;
    RETURN;
  END IF;

  -- A new phone (or a reinstall): its one-time keys are not the old ones.
  DELETE FROM e2ee_one_time_keys k WHERE k.user_id = v_me;
  UPDATE e2ee_devices d
     SET device_id = p_device, identity_key = p_identity, signing_key = p_signing,
         signature = p_signature, fallback_key_id = p_fallback_id, fallback_key = p_fallback,
         fallback_signature = p_fallback_signature, updated_at = v_now, keys_changed_at = v_now
   WHERE d.user_id = v_me;
  RETURN QUERY SELECT true, false, v_now;
END;
$$;
--> statement-breakpoint

-- My device as stored (the API checks one-time key signatures against it).
CREATE FUNCTION app_e2ee_my_device()
  RETURNS TABLE (device_id varchar, signing_key varchar)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT d.device_id, d.signing_key FROM e2ee_devices d WHERE d.user_id = app_current_user()
$$;
--> statement-breakpoint

-- POST /e2ee/one-time-keys, signatures already checked against p_signing.
-- p_keys: [{ keyId, key, signature }]. Only for my current device with that
-- signing key (MMD09 otherwise: a new phone replaced it meanwhile). The same
-- key sent again is ignored; another key under a used id is MMK09. At most
-- 500 stored. Returns how many I have now.
CREATE FUNCTION app_e2ee_add_one_time_keys(p_device varchar, p_signing varchar, p_keys jsonb)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me    uuid := app_current_user();
  v_dev   e2ee_devices%ROWTYPE;
  v_count integer;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'no user' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_dev FROM e2ee_devices d WHERE d.user_id = v_me FOR UPDATE;
  IF v_dev.user_id IS NULL OR v_dev.device_id <> p_device OR v_dev.signing_key <> p_signing THEN
    RAISE EXCEPTION 'deviceId: not your current device; upload its keys with PUT /e2ee/keys first'
      USING ERRCODE = 'MMD09';
  END IF;

  IF EXISTS (SELECT 1
               FROM jsonb_to_recordset(p_keys) AS n("keyId" varchar, key varchar)
               JOIN e2ee_one_time_keys k ON k.user_id = v_me AND k.key_id = n."keyId"
              WHERE k.key <> n.key) THEN
    RAISE EXCEPTION 'keys: a keyId is already used for another key' USING ERRCODE = 'MMK09';
  END IF;

  INSERT INTO e2ee_one_time_keys (user_id, key_id, key, signature)
  SELECT v_me, n."keyId", n.key, n.signature
    FROM jsonb_to_recordset(p_keys) AS n("keyId" varchar, key varchar, signature varchar)
  ON CONFLICT (user_id, key_id) DO NOTHING;

  SELECT count(*)::integer INTO v_count FROM e2ee_one_time_keys k WHERE k.user_id = v_me;
  IF v_count > 500 THEN
    RAISE EXCEPTION 'keys: at most 500 one-time keys may be stored; upload more when the count drops'
      USING ERRCODE = 'MM400';
  END IF;
  RETURN v_count;
END;
$$;
--> statement-breakpoint

CREATE FUNCTION app_e2ee_one_time_key_count() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT count(*)::integer FROM e2ee_one_time_keys k WHERE k.user_id = app_current_user()
$$;
--> statement-breakpoint

-- POST /e2ee/claim. Every user is checked first: myself → MM400, a block
-- either way → MMB03, anyone else I may not use → MM403; then nothing is
-- claimed. Per user: their device keys and ONE one-time key, deleted as it is
-- handed out (two claims at once never get the same key), or the fallback
-- key when none are left. A user with no keys yet: a row with no device.
CREATE FUNCTION app_e2ee_claim(p_users uuid[])
  RETURNS TABLE (user_id uuid, device_id varchar, identity_key varchar, signing_key varchar,
                 signature varchar, key_id varchar, key varchar, key_signature varchar,
                 fallback boolean, keys_changed_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_me    uuid := app_current_user();
  v_users uuid[];
  v_user  uuid;
  v_dev   e2ee_devices%ROWTYPE;
  v_otk   e2ee_one_time_keys%ROWTYPE;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'no user' USING ERRCODE = '42501';
  END IF;
  SELECT array_agg(DISTINCT u) INTO v_users FROM unnest(p_users) AS u WHERE u IS NOT NULL;
  IF v_users IS NULL OR cardinality(v_users) > 50 THEN
    RAISE EXCEPTION 'userIds: between 1 and 50 people' USING ERRCODE = 'MM400';
  END IF;

  FOREACH v_user IN ARRAY v_users LOOP
    IF v_user = v_me THEN
      RAISE EXCEPTION 'userIds: you cannot claim your own keys' USING ERRCODE = 'MM400';
    END IF;
    IF app_chat_user_live(v_user) AND app_chat_blocked(v_user) THEN
      RAISE EXCEPTION 'blocked' USING ERRCODE = 'MMB03';
    END IF;
    IF NOT app_e2ee_may_use(v_user) THEN
      RAISE EXCEPTION 'you may not message this person' USING ERRCODE = 'MM403';
    END IF;
  END LOOP;

  FOREACH v_user IN ARRAY v_users LOOP
    SELECT * INTO v_dev FROM e2ee_devices d WHERE d.user_id = v_user;
    IF v_dev.user_id IS NULL THEN
      RETURN QUERY SELECT v_user, NULL::varchar, NULL::varchar, NULL::varchar, NULL::varchar,
                          NULL::varchar, NULL::varchar, NULL::varchar, NULL::boolean, NULL::timestamptz;
      CONTINUE;
    END IF;

    v_otk := NULL;
    DELETE FROM e2ee_one_time_keys k
     WHERE (k.user_id, k.key_id) = (SELECT o.user_id, o.key_id FROM e2ee_one_time_keys o
                                     WHERE o.user_id = v_user
                                     ORDER BY o.created_at, o.key_id
                                     LIMIT 1
                                     FOR UPDATE SKIP LOCKED)
    RETURNING k.* INTO v_otk;

    IF v_otk.user_id IS NOT NULL THEN
      RETURN QUERY SELECT v_user, v_dev.device_id, v_dev.identity_key, v_dev.signing_key, v_dev.signature,
                          v_otk.key_id, v_otk.key, v_otk.signature, false, v_dev.keys_changed_at;
    ELSE
      RETURN QUERY SELECT v_user, v_dev.device_id, v_dev.identity_key, v_dev.signing_key, v_dev.signature,
                          v_dev.fallback_key_id, v_dev.fallback_key, v_dev.fallback_signature, true,
                          v_dev.keys_changed_at;
    END IF;
  END LOOP;
END;
$$;
--> statement-breakpoint

-- GET /e2ee/keys/{userId}: identity keys for the security code. Mine, or
-- someone I may use (42501 → 404 otherwise, like a profile). No row: no keys yet.
CREATE FUNCTION app_e2ee_keys(p_user uuid)
  RETURNS TABLE (device_id varchar, identity_key varchar, signing_key varchar, signature varchar,
                 keys_changed_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF app_current_user() IS NULL
     OR (p_user IS DISTINCT FROM app_current_user() AND NOT app_e2ee_may_use(p_user)) THEN
    RAISE EXCEPTION 'no such user' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT d.device_id, d.identity_key, d.signing_key, d.signature, d.keys_changed_at
      FROM e2ee_devices d WHERE d.user_id = p_user;
END;
$$;
--> statement-breakpoint

-- Who hears e2ee.keys_changed about me: everyone in a chat with me now, live,
-- no block either way.
CREATE FUNCTION app_e2ee_key_audience() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(array_agg(DISTINCT theirs.user_id), '{}')
    FROM conversation_members mine
    JOIN conversation_members theirs
      ON theirs.conversation_id = mine.conversation_id AND theirs.user_id <> mine.user_id
    JOIN users u ON u.id = theirs.user_id AND u.deleted_at IS NULL
   WHERE mine.user_id = app_current_user() AND mine.left_at IS NULL
     AND theirs.left_at IS NULL
     AND NOT app_chat_blocked(theirs.user_id)
$$;
--> statement-breakpoint

-- ─── Grants ─────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION app_e2ee_may_use(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_e2ee_put_keys(varchar, varchar, varchar, varchar, varchar, varchar, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_e2ee_my_device() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_e2ee_add_one_time_keys(varchar, varchar, jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_e2ee_one_time_key_count() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_e2ee_claim(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_e2ee_keys(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_e2ee_key_audience() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_e2ee_put_keys(varchar, varchar, varchar, varchar, varchar, varchar, varchar) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_e2ee_my_device() TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_e2ee_add_one_time_keys(varchar, varchar, jsonb) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_e2ee_one_time_key_count() TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_e2ee_claim(uuid[]) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_e2ee_keys(uuid) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_e2ee_key_audience() TO mm_app;
