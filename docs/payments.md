# Payments (course payment plans & reminders) — Phase 1

Tracks each student's course payment schedule and sends WhatsApp reminders.
Payments are confirmed **manually** (static UPI QR), by a marketer.

## Setup

1. Apply `supabase/migrations/069_payment_schedules.sql` and
   `070_redeem_invitation_payment_tables.sql`.
2. Cron: `.github/workflows/cron.yml` now also calls
   `GET /api/payments/cron` (same `x-cron-secret` / `AUTOMATION_CRON_SECRET`
   as the automations cron). Reminders go out once the local hour reaches
   `PAYMENTS_REMINDER_HOUR` (default `9`) in `PAYMENTS_TIMEZONE`
   (default `Asia/Kolkata`).
3. `PAYMENTS_TEMPLATE_LANGUAGE` (default `en_US`) must match the approved
   template language.
4. Create and get approved in Meta (category **Utility**), then
   *Sync from Meta* in Settings:

| Template name | Body | Header |
| --- | --- | --- |
| `payment_reminder_2d` | `Hi {{1}}, your {{2}} installment of {{3}} is due on {{4}}. Pay by scanning the QR below.` | IMAGE = your static UPI QR |
| `payment_reminder_1d` | same body | IMAGE = QR |
| `payment_due_today` | same body | IMAGE = QR |
| `payment_overdue` | same body (wording may be firmer) | IMAGE = QR |
| `payment_received` | `Hi {{1}}, we received your payment of {{2}} for {{3}}. Thank you!` | — |
| `class_start_reminder` | `Hi {{1}}, your {{2}} class starts on {{3}}. See you there!` | — |

The QR is the template's static image header, so every reminder carries it
along with the pending amount.

## Workflow

1. **Admin** adds a course with its plans under *Payments → Courses & plans*.
   Each plan has a **fixed total** (e.g. Full payment ₹40,000; 3 months
   3 × ₹14,000 = ₹42,000) — not a percentage.
2. **Marketer** (agent role or above) creates a *New payment plan* for a
   contact: picks the course and plan for them (or a one-off custom plan),
   the class start date, and optionally a first-due date / grace days.
   Installments are generated monthly from the first due date.
3. The cron sends, per unpaid installment: 2 days before, 1 day before, on
   the due day, then once per day while within the grace period. Class start
   gets one reminder 2 days before. Each send is claimed in `payment_events`
   (unique per installment + kind + due date), so retries never double-send;
   failed sends are retried up to 3 times.
4. After the grace period (max 3 days, default 2) a `suspend_due` event is
   **logged only** — LMS suspend/restore is Phase 3.
5. **Mark paid** (records UPI ref, completes the plan when none are left,
   sends `payment_received`).
6. **Extend**: agent+ can move a due date once per installment, up to 30
   days, with a mandatory reason. Audited in `payment_events`.

## Not in Phase 1

Razorpay / dynamic QR, PDF invoice, LMS suspend/restore, region-based
notification, student-chosen payment day.
