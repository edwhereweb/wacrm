# Payments (course payment plans & reminders) — Phases 1–2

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

## Phase 2 — card links, auto-paid, invoices

Static QR stays the default. **Only for students who ask to pay by card**,
a marketer clicks **Card link** on an installment: a Razorpay payment link is
created (one per installment, partial payment off) and WhatsApped. When the
student pays, Razorpay calls us and the installment is marked paid
automatically — same path as *Mark paid* (invoice number, audit, plan
completion, confirmation).

Setup:

1. Apply `071_payments_razorpay_invoices.sql`.
2. Env: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`.
   Without the key the Card link button is hidden.
3. Razorpay Dashboard → Webhooks: URL `https://<site>/api/webhooks/razorpay`,
   event **`payment_link.paid`**, secret = `RAZORPAY_WEBHOOK_SECRET`.
   A payment smaller than the installment is never auto-settled; it is
   logged as `razorpay_amount_mismatch` for a human.
4. Two more templates (Utility), approved in Meta:

| Template name | Body | Header |
| --- | --- | --- |
| `payment_card_link` | `Hi {{1}}, pay your {{2}} installment of {{3}} by card/UPI here: {{4}}` | — |
| `payment_invoice` | `Hi {{1}}, we received your payment of {{2}} for {{3}}. Your invoice is attached.` | DOCUMENT (sample PDF) |

Invoices: every paid installment gets a number (`INV-YYMM-00001`, per-account
counter). The PDF is generated on demand and served from
`/api/payments/invoice/<id>.pdf?t=<signed token>` — the token (HMAC with
`PAYMENTS_INVOICE_SECRET`, falling back to `ENCRYPTION_KEY`) is what lets
WhatsApp fetch it without a login, and only for that installment once paid.
`NEXT_PUBLIC_SITE_URL` must be set. If `payment_invoice` is not approved or
fails, the plain `payment_received` text is sent instead. Seller name /
address / GSTIN come from *Courses & plans → Invoice details*. Amounts print
as "Rs." and non-Latin names as "?" (standard PDF fonts).

## Phase 3 — suspend / restore LMS access

Needs the LMS change (`edwhere-lms`, `docs/ACCESS-SUSPENSION.md`): deploy it,
run `prisma db push`, and add the `enrollments:write` scope to the API key that
WACRM uses (Settings → LMS integration). Then apply
`072_payments_access_suspension.sql`.

- Each course needs its **LMS course id** (Courses & plans). Without it the
  course is flagged and overdue students are *not* suspended.
- Once an installment is past its grace period, the cron calls
  `POST {LMS}/api/v1/enrollments/suspend` (matched by phone/email). It keeps
  trying every cycle (3 attempts a day) until the LMS confirms, so LMS
  downtime cannot leave an overdue student with access. The plan then shows
  *Course access suspended*; the learner sees a "payment pending" banner and
  cannot re-buy the course. Progress is kept.
- **Restore** is automatic: marking paid (manually or via Razorpay) or
  extending a due date calls `/restore` as soon as **no** pending installment
  is still overdue. If that call fails, the cron sweep retries every 5 minutes
  (any hour), and a failure is audited as `access_restore_failed`.
- Auth/scope errors (401/403) are not retried; fix the key and the next day's
  attempt succeeds.

## Phase 4 — better invoices, regions, overview

Apply `073_payments_phase4.sql`. All settings are under *Payments → Courses &
plans → Invoice, GST & region settings*.

**Invoices.** Now render ₹ and Malayalam text properly (Noto Sans / Noto Sans
Malayalam in `src/lib/payments/fonts`, shaped with HarfBuzz because fontkit
garbles common conjuncts such as ശ്രീ and ലക്ഷ്മി). Set a **GST %** and the
document becomes a *Tax invoice* (when a GSTIN is also set) with SAC 999293
and CGST+SGST or IGST lines. Prices are treated as **GST-inclusive**; the
invoice splits the amount into taxable value and tax. The split is
account-wide (we don't know each student's state), so choose the one that
fits most of your students — and have your accountant confirm the rate, SAC
and wording. With GST 0 it stays a plain receipt. Characters neither font can
draw (e.g. Tamil) print as "?".

**Regions.** Students whose phone starts with one of the *WhatsApp country
codes* (default `91`) are reminded on WhatsApp; everyone else gets an **email**
(reminders, class start, card link, confirmation + invoice link). We do not
fall back to WhatsApp for those students. Email students can't scan a UPI QR,
so reminder emails include a Razorpay link (created once per installment, if
Razorpay is configured; otherwise the email asks them to reply). Setup:
`SMTP_URL` (e.g. `smtps://user:pass@host:465`) and `PAYMENTS_EMAIL_FROM`
(e.g. `Edwhere <billing@example.com>`). Creating a plan warns when a
non-WhatsApp student has no email or SMTP is missing; the failed reminders
show up in `payment_events`.

**Overview.** *Payments → Overview*: collected this month (QR vs Razorpay),
collection rate for installments due that month, outstanding, overdue,
suspended students, next-7-days, and totals per course. *Export* downloads the
month's (or all) installments as CSV (formula-safe). Month boundaries use
`PAYMENTS_TIMEZONE`.

## Phase 5 — follow-up tools and safe testing

- **Tracker:** plans are sorted worst-first (past grace → overdue → due today).
  Each plan has **Open chat** (inbox, searched by phone), **History** (every
  reminder / payment / extension / suspension with status, channel and error)
  and — when messages failed in the last 14 days — a red badge with the cause
  and a **Retry** button. A failed reminder is retried automatically up to 3
  times; after that it waits for **Retry** (fix the cause first: template not
  approved, student has no email, LMS key…). The next cron run picks it up if
  that reminder is still due today.
- **Dry run:** `GET /api/payments/cron?dry_run=1` (same `x-cron-secret`) lists
  what a real run *would* do — reminder, class-start and suspension actions,
  with channel, masked phone and whether it was already handled — and changes
  nothing (no claims, sends, suspends or restores; the send hour is ignored).
  `&now=2027-01-10T06:00:00Z` (dry run only) simulates another moment, e.g.
  tomorrow, against your real data.
- **Test seed:** `scripts/payments-test-seed.mjs` creates a throwaway
  "ZZ TEST" course and one plan per stage of the ladder for a contact, so the
  end-to-end checklist can be run in minutes. Use a contact that is your own
  phone/email — the real cron will message it. `--clean` removes it.

```bash
node --env-file=.env.local scripts/payments-test-seed.mjs --account <account_uuid> --contact <contact_uuid> [--lms-course <id>]
```

## Not yet

Per-student GST state (place of supply), student-chosen payment day, regional
SMS/push channels, in-app notifications for staff (the notifications table is
tied to conversation assignment).
