-- ─── Replies are for the sender (BE-25) ─────────────────────────────────────
--
-- Hand-written; no schema change. Journal entry added alongside.
--
-- 0005 let ANY member of the capsule's vault read its replies:
--
--   USING (app_vault_role(app_capsule_vault(capsule_id)) IS NOT NULL)
--
-- A reply is written to the person who sent the capsule, by someone who may be
-- answering their dead mother or a grandfather they never met. Nothing about a
-- shared family vault makes that the whole family's to read. BE-25 states it
-- plainly: another user in the same vault gets 404.
--
-- So the read policy narrows to the capsule's owner, through the same
-- `app_owns_capsule()` the write policies already use, and the rule lives in
-- one place for every reader, not only the new replies endpoint.
--
-- Unaffected: the worker reads replies through its own `replies_worker`
-- policy (0026), and the recipient writes through `app_post_reply()`.

DROP POLICY IF EXISTS capsule_replies_read ON capsule_replies;
--> statement-breakpoint
CREATE POLICY capsule_replies_read ON capsule_replies FOR SELECT
  USING (app_owns_capsule(capsule_id));
