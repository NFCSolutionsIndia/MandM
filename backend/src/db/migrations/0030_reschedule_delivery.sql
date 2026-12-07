-- ─── Moving a sealed capsule's delivery with its date (BE-27) ───────────────
--
-- Hand-written; no schema change. Journal entry added alongside.
--
-- `capsule_freeze()` (0005) lets the owner change `unlock_at` on a sealed
-- capsule while the editable window is open, but the `capsule_delivery` job
-- created at seal kept its old `run_at`. An earlier date waited for the old
-- one; a later date was claimed early, failed as "in the future" and retried
-- a day later.
--
-- The API role cannot fix that itself: 0005 gives it INSERT on
-- `scheduled_jobs` and nothing else, on purpose, so a compromised handler can
-- neither read who is expecting a capsule nor move a `run_at`. This function
-- keeps that promise. It takes only the capsule id and sets the job's
-- `run_at` to the capsule's OWN `unlock_at`, which the freeze trigger already
-- guards. The caller cannot choose a time, and only the owner may call it.
--
-- Returns what it did:
--   'rescheduled'  a pending job now runs at the new date
--   'created'      there was no pending job (e.g. it was completed after a
--                  cancel), so one was scheduled exactly as seal() does
--   'running'      a worker holds the job right now; the caller refuses (409)
--   'not_sealed'   the capsule is not 'sealed'; the caller refuses (409)
--
-- Called in the same transaction as the UPDATE of `capsules`, after it, so
-- it reads the new date and a refusal rolls both back.

CREATE OR REPLACE FUNCTION app_reschedule_capsule_delivery(p_capsule uuid)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_state  text;
  v_unlock timestamptz;
  v_job    uuid;
  v_jstate text;
BEGIN
  SELECT c.state, c.unlock_at INTO v_state, v_unlock
    FROM capsules c
   WHERE c.id = p_capsule AND c.owner_id = app_current_user()
     FOR UPDATE;

  -- Not the owner, or no such capsule: the same answer as for anything else
  -- the caller cannot see.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'capsule not found' USING ERRCODE = '42501';
  END IF;

  IF v_state <> 'sealed' THEN
    RETURN 'not_sealed';
  END IF;

  IF v_unlock IS NULL THEN
    -- A milestone or manual capsule without a date has nothing to schedule.
    RETURN 'not_sealed';
  END IF;

  -- A job a worker holds is not moved under it. Locked so a claim cannot
  -- slip in between this check and the UPDATE below.
  SELECT j.id, j.state INTO v_job, v_jstate
    FROM scheduled_jobs j
   WHERE j.kind = 'capsule_delivery'
     AND j.payload->>'capsuleId' = p_capsule::text
     AND j.state IN ('pending', 'claimed', 'running')
   ORDER BY (j.state = 'pending'), j.created_at DESC
   LIMIT 1
     FOR UPDATE;

  IF FOUND AND v_jstate <> 'pending' THEN
    RETURN 'running';
  END IF;

  IF FOUND THEN
    UPDATE scheduled_jobs
       SET run_at = v_unlock
     WHERE id = v_job;
    RETURN 'rescheduled';
  END IF;

  INSERT INTO scheduled_jobs (id, kind, run_at, payload, state)
  VALUES (uuid_generate_v7(), 'capsule_delivery', v_unlock,
          jsonb_build_object('capsuleId', p_capsule), 'pending');
  RETURN 'created';
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_reschedule_capsule_delivery(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_reschedule_capsule_delivery(uuid) TO mm_app;
