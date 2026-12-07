-- ─── Registering a phone for push (BE-31) ───────────────────────────────────
--
-- Hand-written; no schema change. Journal entry added alongside.
--
-- `devices.device_token` is unique across ALL users (a token is one install),
-- and `devices_own` (0002) lets a user see only their own rows. So when a
-- phone that was signed in as one account signs in as another, a plain INSERT
-- hits the unique key on a row the caller cannot see or update, and the
-- phone can never register for its new owner (an uninstall or a crash means
-- the app never got to call DELETE on sign-out).
--
-- `app_register_device` upserts by token and moves the row to the caller.
-- That is the right owner: holding the token means being that install, and
-- the previous account stops getting pushes on a phone it no longer uses.
-- It reveals nothing: it returns only the row id.
--
-- `app_forget_device` is for the worker, which may not DELETE (0011): APNs
-- and FCM say plainly when a token is dead, and a dead token kept is a push
-- that fails silently forever.

CREATE OR REPLACE FUNCTION app_register_device(
  p_token        varchar,
  p_provider     varchar,
  p_platform     varchar,
  p_bundle_id    varchar,
  p_device_model varchar,
  p_app_version  varchar
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_me uuid := app_current_user();
  v_id uuid;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'no signed-in user' USING ERRCODE = '42501';
  END IF;

  INSERT INTO devices
    (id, user_id, device_token, push_provider, platform, bundle_id, device_model, app_version)
  VALUES
    (uuid_generate_v7(), v_me, p_token, p_provider, p_platform, p_bundle_id, p_device_model, p_app_version)
  ON CONFLICT (device_token) DO UPDATE
     SET user_id       = EXCLUDED.user_id,
         push_provider = EXCLUDED.push_provider,
         platform      = EXCLUDED.platform,
         bundle_id     = EXCLUDED.bundle_id,
         device_model  = EXCLUDED.device_model,
         app_version   = EXCLUDED.app_version,
         -- A re-registered token is live by definition.
         failure_count = 0
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_forget_device(p_device uuid)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  DELETE FROM devices WHERE id = p_device
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_register_device(varchar, varchar, varchar, varchar, varchar, varchar) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_forget_device(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_register_device(varchar, varchar, varchar, varchar, varchar, varchar) TO mm_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_forget_device(uuid) TO mm_worker;
