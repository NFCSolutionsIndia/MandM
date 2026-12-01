ALTER TABLE "capsule_replies" ADD COLUMN "notified_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "dedupe_key" varchar(200);--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "pending_channels" text[] DEFAULT ARRAY[]::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "send_after" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "ix_replies_unnotified" ON "capsule_replies" USING btree ("created_at") WHERE "capsule_replies"."notified_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_notifications_dedupe" ON "notifications" USING btree ("user_id","dedupe_key") WHERE "notifications"."dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ix_notifications_email_due" ON "notifications" USING btree ("send_after") WHERE 'email' = ANY("notifications"."pending_channels");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "ck_notifications_pending_channels" CHECK ("pending_channels" <@ ARRAY['push', 'email']::text[]);--> statement-breakpoint

-- ─── Notification producers (BE-15) ─────────────────────────────────────────
--
-- Hand-written, appended to the generated columns above.
--
-- Until now nothing wrote to `notifications`: the worker held an INSERT policy
-- (0011) and no code used it. The producers in src/worker/notifications/ need
-- three more things from the database, each as narrow as it can be:
--
--   1. a way to say a thing ONCE        notifications.dedupe_key, unique per user
--   2. to know which replies are new     capsule_replies.notified_at
--   3. to respect quiet hours            app_quiet_until(), in the user's zone
--
-- Policies follow the 0011 pattern: scoped TO mm_worker, added on top of the
-- PUBLIC ones, which still deny the worker everything else.

-- When an outbound notification may go out: `p_now`, unless that falls inside
-- the quiet hours `p_start`–`p_end` (wall-clock, in `p_tz`), in which case the
-- instant they end. A window may cross midnight (22:00–07:00).
CREATE FUNCTION app_quiet_until(
  p_tz    varchar,
  p_start time,
  p_end   time,
  p_now   timestamptz
) RETURNS timestamptz
  LANGUAGE plpgsql STABLE PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_local timestamp;
  v_time  time;
  v_day   date;
BEGIN
  IF p_start IS NULL OR p_end IS NULL OR p_start = p_end OR p_now IS NULL THEN
    RETURN p_now;
  END IF;

  v_local := p_now AT TIME ZONE COALESCE(NULLIF(p_tz, ''), 'UTC');
  v_time  := v_local::time;
  v_day   := v_local::date;

  IF p_start < p_end THEN
    -- 13:00–15:00, within one day.
    IF v_time >= p_start AND v_time < p_end THEN
      RETURN (v_day + p_end) AT TIME ZONE COALESCE(NULLIF(p_tz, ''), 'UTC');
    END IF;
  ELSE
    -- 22:00–07:00, across midnight.
    IF v_time >= p_start THEN
      RETURN ((v_day + 1) + p_end) AT TIME ZONE COALESCE(NULLIF(p_tz, ''), 'UTC');
    ELSIF v_time < p_end THEN
      RETURN (v_day + p_end) AT TIME ZONE COALESCE(NULLIF(p_tz, ''), 'UTC');
    END IF;
  END IF;

  RETURN p_now;
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_quiet_until(varchar, time, time, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_quiet_until(varchar, time, time, timestamptz) TO mm_worker, mm_app;
--> statement-breakpoint

-- The occasion sweep counts days the same way GET /moments/upcoming does
-- (0022), so "in 6 days" in the bell and on Home cannot disagree. Those were
-- granted to mm_app only.
GRANT EXECUTE ON FUNCTION app_date_in_year(date, int) TO mm_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_date_in_month(date, date) TO mm_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_next_occurrence(date, varchar, date) TO mm_worker;
--> statement-breakpoint

-- ─── notifications ──────────────────────────────────────────────────────────
--
-- The worker reads them to find what is due to go out, and may change only
-- the delivery bookkeeping. It can never rewrite what a notification SAYS.
CREATE POLICY notifications_worker_read ON notifications FOR SELECT TO mm_worker
  USING (true);
--> statement-breakpoint
CREATE POLICY notifications_worker_dispatch ON notifications FOR UPDATE TO mm_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint
REVOKE UPDATE ON notifications FROM mm_worker;
--> statement-breakpoint
GRANT UPDATE (pending_channels, channels_sent, send_after) ON notifications TO mm_worker;
--> statement-breakpoint

-- The app marks read, and that is all (BE-12). Its table-wide UPDATE grant
-- would also have let a request handler rewrite the new bookkeeping columns.
REVOKE UPDATE ON notifications FROM mm_app;
--> statement-breakpoint
GRANT UPDATE (read_at) ON notifications TO mm_app;
--> statement-breakpoint

-- ─── capsule_replies ────────────────────────────────────────────────────────
--
-- Read, to tell the sender; update `notified_at` and nothing else. The reply
-- itself was written by somebody with no account and stays exactly as written.
CREATE POLICY replies_worker ON capsule_replies FOR SELECT TO mm_worker
  USING (true);
--> statement-breakpoint
CREATE POLICY replies_worker_notified ON capsule_replies FOR UPDATE TO mm_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint
REVOKE UPDATE ON capsule_replies FROM mm_worker;
--> statement-breakpoint
GRANT UPDATE (notified_at) ON capsule_replies TO mm_worker;
--> statement-breakpoint

-- Replies that existed before this migration are history, not news. Without
-- this the first sweep would ring every sender's bell for every old reply.
UPDATE capsule_replies SET notified_at = created_at WHERE notified_at IS NULL;
--> statement-breakpoint

-- ─── capsules and recipients: `opened` ──────────────────────────────────────
--
-- A reply moves its capsule to `opened` (app_post_reply, 0005), and 0015 left
-- that state invisible to the worker. The reply sweep must see the capsule to
-- know whom to tell. Still not `draft`. The UPDATE policy is unchanged, so the
-- worker cannot move an opened capsule anywhere.
DROP POLICY capsules_worker ON capsules;
--> statement-breakpoint
CREATE POLICY capsules_worker ON capsules FOR SELECT TO mm_worker
  USING (state IN ('sealed', 'delivering', 'delivered', 'opened', 'cancelled', 'failed'));
--> statement-breakpoint

DROP POLICY recipients_worker ON capsule_recipients;
--> statement-breakpoint
CREATE POLICY recipients_worker ON capsule_recipients FOR SELECT TO mm_worker
  USING (
    EXISTS (
      SELECT 1 FROM capsules c
      WHERE c.id = capsule_recipients.capsule_id
        AND c.state IN ('sealed', 'delivering', 'delivered', 'opened', 'cancelled', 'failed')
    )
  );
--> statement-breakpoint

-- ─── event_members ──────────────────────────────────────────────────────────
--
-- Who an occasion is about: "Dad turns 60", not "Birthday is in 6 days".
-- 0011 gave the worker events and members but not the link between them.
CREATE POLICY event_members_worker ON event_members FOR SELECT TO mm_worker
  USING (true);
