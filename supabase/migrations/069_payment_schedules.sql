-- ============================================================
-- 069_payment_schedules.sql — course payment plans, per-student
-- installment schedules, reminder/audit events (Payments, Phase 1).
--
-- Model
--   payment_courses        a sellable course + list price (optionally
--                          mapped to an LMS course id for later
--                          suspend/restore).
--   payment_plan_options   per-course plans: 1 installment = "full pay"
--                          (fixed discounted amount), N = split plan.
--                          total_amount is a FIXED amount, not a %.
--   student_payment_plans  one plan chosen (by the counselor) for a
--                          contact + course; amounts are snapshotted.
--   payment_installments   the dated rows the reminder cron works on.
--   payment_events         audit trail AND reminder idempotency: a
--                          unique (installment, kind, due_date) means a
--                          reminder is sent at most once per due date.
--   payment_settings       per-account grace days (max 3).
--
-- RLS: members read; agent+ write schedule data (marketers are
-- agents); admin+ manage courses/plans/settings. The cron uses the
-- service role.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS payment_settings (
  account_id   uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  grace_days   integer NOT NULL DEFAULT 2 CHECK (grace_days BETWEEN 0 AND 3),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_courses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  title          text NOT NULL,
  lms_course_id  text,
  list_price     numeric(12,2) NOT NULL CHECK (list_price >= 0),
  currency       text NOT NULL DEFAULT 'INR',
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_courses_account_idx
  ON payment_courses (account_id);

CREATE TABLE IF NOT EXISTS payment_plan_options (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  course_id         uuid NOT NULL REFERENCES payment_courses(id) ON DELETE CASCADE,
  label             text NOT NULL,
  installment_count integer NOT NULL CHECK (installment_count BETWEEN 1 AND 24),
  -- Fixed grand total for this plan (e.g. full pay 40000, 3 months 42000).
  total_amount      numeric(12,2) NOT NULL CHECK (total_amount > 0),
  interval_months   integer NOT NULL DEFAULT 1 CHECK (interval_months BETWEEN 1 AND 12),
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_plan_options_course_idx
  ON payment_plan_options (course_id);

CREATE TABLE IF NOT EXISTS student_payment_plans (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id       uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  course_id        uuid NOT NULL REFERENCES payment_courses(id) ON DELETE RESTRICT,
  plan_option_id   uuid REFERENCES payment_plan_options(id) ON DELETE SET NULL,
  plan_label       text NOT NULL,
  total_amount     numeric(12,2) NOT NULL CHECK (total_amount > 0),
  class_start_date date NOT NULL,
  -- NULL = use the account default (payment_settings.grace_days).
  grace_days       integer CHECK (grace_days BETWEEN 0 AND 3),
  status           text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'cancelled')),
  is_custom        boolean NOT NULL DEFAULT false,
  notes            text,
  created_by       uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS student_payment_plans_account_status_idx
  ON student_payment_plans (account_id, status);
CREATE INDEX IF NOT EXISTS student_payment_plans_contact_idx
  ON student_payment_plans (contact_id);

CREATE TABLE IF NOT EXISTS payment_installments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plan_id       uuid NOT NULL REFERENCES student_payment_plans(id) ON DELETE CASCADE,
  seq           integer NOT NULL CHECK (seq >= 1),
  amount        numeric(12,2) NOT NULL CHECK (amount > 0),
  due_date      date NOT NULL,
  original_due_date date NOT NULL,
  status        text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'cancelled')),
  paid_at       timestamptz,
  paid_by       uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  payment_ref   text,
  extension_count integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, seq)
);
CREATE INDEX IF NOT EXISTS payment_installments_due_idx
  ON payment_installments (account_id, status, due_date);

CREATE TABLE IF NOT EXISTS payment_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plan_id        uuid NOT NULL REFERENCES student_payment_plans(id) ON DELETE CASCADE,
  installment_id uuid REFERENCES payment_installments(id) ON DELETE CASCADE,
  -- reminder_d2 | reminder_d1 | reminder_due | overdue_<n> | class_start
  -- | paid_confirmation | suspend_due | marked_paid | extended | plan_created
  kind           text NOT NULL,
  due_date       date,
  status         text NOT NULL DEFAULT 'sent'
    CHECK (status IN ('pending', 'sent', 'failed', 'recorded')),
  attempts       integer NOT NULL DEFAULT 1,
  message_id     uuid REFERENCES messages(id) ON DELETE SET NULL,
  error          text,
  detail         jsonb,
  actor_id       uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
-- At most one reminder per (installment, kind, due date): the claim.
CREATE UNIQUE INDEX IF NOT EXISTS payment_events_installment_kind_uniq
  ON payment_events (installment_id, kind, due_date)
  WHERE installment_id IS NOT NULL AND status IN ('pending', 'sent', 'failed');
-- Plan-level one-shots (class_start).
CREATE UNIQUE INDEX IF NOT EXISTS payment_events_plan_kind_uniq
  ON payment_events (plan_id, kind)
  WHERE installment_id IS NULL AND kind = 'class_start';
CREATE INDEX IF NOT EXISTS payment_events_plan_idx
  ON payment_events (plan_id, created_at DESC);

-- ---- RLS ---------------------------------------------------
ALTER TABLE payment_settings       ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_courses        ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_plan_options   ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_payment_plans  ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_installments   ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_events         ENABLE ROW LEVEL SECURITY;

-- Members read everything in their account.
DROP POLICY IF EXISTS payment_settings_select ON payment_settings;
CREATE POLICY payment_settings_select ON payment_settings FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS payment_courses_select ON payment_courses;
CREATE POLICY payment_courses_select ON payment_courses FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS payment_plan_options_select ON payment_plan_options;
CREATE POLICY payment_plan_options_select ON payment_plan_options FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS student_payment_plans_select ON student_payment_plans;
CREATE POLICY student_payment_plans_select ON student_payment_plans FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS payment_installments_select ON payment_installments;
CREATE POLICY payment_installments_select ON payment_installments FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS payment_events_select ON payment_events;
CREATE POLICY payment_events_select ON payment_events FOR SELECT
  USING (is_account_member(account_id));

-- Admin+ manage settings, courses and plan options.
DROP POLICY IF EXISTS payment_settings_write ON payment_settings;
CREATE POLICY payment_settings_write ON payment_settings FOR ALL
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS payment_courses_write ON payment_courses;
CREATE POLICY payment_courses_write ON payment_courses FOR ALL
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS payment_plan_options_write ON payment_plan_options;
CREATE POLICY payment_plan_options_write ON payment_plan_options FOR ALL
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

-- Agent+ (marketers) run student schedules day to day.
DROP POLICY IF EXISTS student_payment_plans_write ON student_payment_plans;
CREATE POLICY student_payment_plans_write ON student_payment_plans FOR ALL
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS payment_installments_write ON payment_installments;
CREATE POLICY payment_installments_write ON payment_installments FOR ALL
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS payment_events_insert ON payment_events;
CREATE POLICY payment_events_insert ON payment_events FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

-- ---- updated_at triggers ----------------------------------
CREATE OR REPLACE FUNCTION public.touch_payments_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payment_settings_updated_at ON payment_settings;
CREATE TRIGGER trg_payment_settings_updated_at BEFORE UPDATE ON payment_settings
  FOR EACH ROW EXECUTE FUNCTION public.touch_payments_updated_at();
DROP TRIGGER IF EXISTS trg_payment_courses_updated_at ON payment_courses;
CREATE TRIGGER trg_payment_courses_updated_at BEFORE UPDATE ON payment_courses
  FOR EACH ROW EXECUTE FUNCTION public.touch_payments_updated_at();
DROP TRIGGER IF EXISTS trg_student_payment_plans_updated_at ON student_payment_plans;
CREATE TRIGGER trg_student_payment_plans_updated_at BEFORE UPDATE ON student_payment_plans
  FOR EACH ROW EXECUTE FUNCTION public.touch_payments_updated_at();
DROP TRIGGER IF EXISTS trg_payment_installments_updated_at ON payment_installments;
CREATE TRIGGER trg_payment_installments_updated_at BEFORE UPDATE ON payment_installments
  FOR EACH ROW EXECUTE FUNCTION public.touch_payments_updated_at();
DROP TRIGGER IF EXISTS trg_payment_events_updated_at ON payment_events;
CREATE TRIGGER trg_payment_events_updated_at BEFORE UPDATE ON payment_events
  FOR EACH ROW EXECUTE FUNCTION public.touch_payments_updated_at();
