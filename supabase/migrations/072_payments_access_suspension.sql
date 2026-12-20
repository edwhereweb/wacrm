-- ============================================================
-- 072_payments_access_suspension.sql — Payments, Phase 3.
--
-- student_payment_plans.access_suspended_at records that WACRM has
-- asked the LMS to pause this student's course access for an overdue
-- installment. The reminder cron sets it (after the LMS confirms) and
-- clears it when payment / an extension makes the plan current again.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE student_payment_plans
  ADD COLUMN IF NOT EXISTS access_suspended_at timestamptz;

CREATE INDEX IF NOT EXISTS student_payment_plans_suspended_idx
  ON student_payment_plans (account_id)
  WHERE access_suspended_at IS NOT NULL;
