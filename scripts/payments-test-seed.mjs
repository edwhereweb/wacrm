#!/usr/bin/env node
// ============================================================
// Seed a throwaway payments scenario for an end-to-end test.
//
//   node --env-file=.env.local scripts/payments-test-seed.mjs \
//     --account <account_uuid> --contact <contact_uuid> [--lms-course <id>] [--clean]
//
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
// Use a contact that is YOUR OWN phone/email: the cron will really
// message it. Creates one course "ZZ TEST ..." and one plan per stage of
// the reminder ladder (relative to today), then prints the dry-run URL.
// --clean deletes everything this script created (course name prefix).
// ============================================================

import { createClient } from '@supabase/supabase-js'

const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean)
)
const { account, contact } = args
const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!account || !contact || !url || !key) {
  console.error('Usage: --account <uuid> --contact <uuid> [--lms-course <id>] [--clean]; env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}
const db = createClient(url, key)
const PREFIX = 'ZZ TEST'
const tz = process.env.PAYMENTS_TIMEZONE || 'Asia/Kolkata'
const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date())
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)

const { data: existing } = await db.from('payment_courses').select('id').eq('account_id', account).like('title', `${PREFIX}%`)
if (existing?.length) {
  // Plans reference courses with ON DELETE RESTRICT, so remove them first.
  const ids = existing.map((c) => c.id)
  await db.from('student_payment_plans').delete().in('course_id', ids)
  await db.from('payment_courses').delete().in('id', ids)
  console.log(`Removed ${ids.length} earlier test course(s) and their plans.`)
}
if (args.clean) process.exit(0)

const { data: course, error: ce } = await db.from('payment_courses').insert({
  account_id: account, title: `${PREFIX} Course`, list_price: 100, lms_course_id: typeof args['lms-course'] === 'string' ? args['lms-course'] : null,
}).select('id').single()
if (ce) throw ce

// Each stage: first installment due this many days from today.
const stages = [
  ['2 days before (d2)', 2], ['1 day before (d1)', 1], ['due today', 0],
  ['1 day late (overdue_1)', -1], ['past grace (suspend)', -4],
]
for (const [label, offset] of stages) {
  const { data: plan, error } = await db.from('student_payment_plans').insert({
    account_id: account, contact_id: contact, course_id: course.id, plan_label: label, total_amount: 100,
    class_start_date: addDays(today, 30), grace_days: 2, notes: 'seeded by payments-test-seed',
  }).select('id').single()
  if (error) throw error
  const { error: ie } = await db.from('payment_installments').insert({
    account_id: account, plan_id: plan.id, seq: 1, amount: 100, due_date: addDays(today, offset), original_due_date: addDays(today, offset),
  })
  if (ie) throw ie
  console.log(`✓ ${label.padEnd(26)} due ${addDays(today, offset)}`)
}
console.log(`
Next:
  1. Preview (sends nothing):  curl -H "x-cron-secret: $AUTOMATION_CRON_SECRET" "<site>/api/payments/cron?dry_run=1"
  2. Run for real:             curl -H "x-cron-secret: $AUTOMATION_CRON_SECRET" "<site>/api/payments/cron"
  3. Clean up:                 node --env-file=.env.local scripts/payments-test-seed.mjs --account ${account} --contact ${contact} --clean
`)
