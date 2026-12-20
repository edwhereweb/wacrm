// ============================================================
// Reminder cycle — driven by /api/payments/cron (every ~5 min).
//
// For each pending installment of an active plan we ask
// reminderKindFor() which reminder (if any) applies TODAY in the
// business timezone, then CLAIM it by inserting a payment_events row.
// The partial unique index (installment, kind, due_date) makes the
// claim atomic, so overlapping cron runs / retries never double-send.
// A `failed` claim is retried on later cycles up to MAX_ATTEMPTS.
//
// `suspend_due` calls the LMS to suspend course access (lms-access.ts);
// paying or extending restores it via restorePlanAccessIfCurrent().
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { isUniqueViolation } from '@/lib/contacts/dedupe';
import {
  addDays,
  clampGraceDays,
  DEFAULT_TIMEZONE,
  formatAmount,
  formatDisplayDate,
  localNow,
  reminderKindFor,
  type ReminderKind,
} from '@/lib/payments/schedule';
import {
  sendPaymentNotice,
  type PaymentTemplateKey,
} from '@/lib/payments/notify';
import { ensureCardLink } from '@/lib/payments/card-link';
import { channelForPhone, DEFAULT_DIAL_CODES } from '@/lib/payments/region';
import {
  LmsAccessError,
  suspendPlanAccess,
  sweepRestores,
} from '@/lib/payments/lms-access';

export const MAX_ATTEMPTS = 3;
const BATCH = 200;

export interface CycleSummary {
  skipped?: 'before_send_hour';
  scanned: number;
  sent: number;
  failed: number;
  suspendDue: number;
  accessSuspended: number;
  accessRestored: number;
  classStart: number;
  /** Dry-run only. */
  planned?: PlannedAction[];
}

interface ContactRow {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
}

interface AccountSettings {
  grace: number | null;
  dialCodes: string[];
  businessName: string;
}

interface PlanEmbed {
  id: string;
  account_id: string;
  status: string;
  grace_days: number | null;
  class_start_date: string;
  access_suspended_at: string | null;
  contact: ContactRow | ContactRow[] | null;
  course: { title: string; currency: string } | { title: string; currency: string }[] | null;
}

interface InstallmentRow {
  id: string;
  account_id: string;
  plan_id: string;
  seq: number;
  amount: number | string;
  due_date: string;
  razorpay_link_url: string | null;
  plan: PlanEmbed | PlanEmbed[] | null;
}

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export function templateKeyFor(kind: ReminderKind): PaymentTemplateKey | null {
  if (kind === 'suspend_due') return null;
  if (kind.startsWith('overdue_')) return 'overdue';
  return kind as 'reminder_d2' | 'reminder_d1' | 'reminder_due';
}

type Claim = { id: string } | null;

async function claimEvent(
  db: SupabaseClient,
  row: {
    account_id: string;
    plan_id: string;
    installment_id: string | null;
    kind: string;
    due_date: string | null;
    status: 'pending' | 'sent';
  }
): Promise<Claim> {
  const { data, error } = await db
    .from('payment_events')
    .insert(row)
    .select('id')
    .single();
  if (!error && data) return { id: data.id as string };
  if (!isUniqueViolation(error)) {
    console.error('[payments] claim failed:', (error as { message?: string })?.message);
    return null;
  }

  // Already claimed: retry only a previously FAILED send, once per cycle.
  let q = db
    .from('payment_events')
    .select('id, status, attempts')
    .eq('plan_id', row.plan_id)
    .eq('kind', row.kind);
  q = row.installment_id
    ? q.eq('installment_id', row.installment_id).eq('due_date', row.due_date as string)
    : q.is('installment_id', null);
  const { data: existing } = await q.maybeSingle();
  if (
    !existing ||
    existing.status !== 'failed' ||
    (existing.attempts as number) >= MAX_ATTEMPTS
  ) {
    return null;
  }
  const { data: won } = await db
    .from('payment_events')
    .update({
      status: 'pending',
      attempts: (existing.attempts as number) + 1,
      error: null,
    })
    .eq('id', existing.id)
    .eq('status', 'failed')
    .select('id');
  return won && won.length > 0 ? { id: existing.id as string } : null;
}

async function settle(
  db: SupabaseClient,
  eventId: string,
  patch: { status: 'sent' | 'failed'; message_id?: string; error?: string }
) {
  const { error } = await db.from('payment_events').update(patch).eq('id', eventId);
  if (error) console.error('[payments] event update failed:', error.message);
}

export interface PlannedAction {
  type: 'reminder' | 'class_start' | 'suspend';
  kind: string;
  /** Masked: last 4 digits only. */
  phone: string;
  channel: 'whatsapp' | 'email' | 'lms';
  dueDate: string | null;
  /** A claim already exists, so a real run would skip it. */
  alreadyHandled: boolean;
}

export interface CycleOptions {
  /**
   * Report what WOULD happen without claiming, sending, suspending or
   * restoring anything. Lets you check the schedule against real data
   * (use with a fake `now` to simulate a day) before it messages students.
   */
  dryRun?: boolean;
}

const maskPhone = (p: string | null) => {
  const d = (p ?? '').replace(/\D/g, '');
  return d.length > 4 ? `${'*'.repeat(d.length - 4)}${d.slice(-4)}` : '****';
};

/** Has a claim for this reminder already been recorded? (dry-run only) */
async function claimExists(
  db: SupabaseClient,
  q: { planId: string; installmentId: string | null; kind: string; dueDate: string | null }
): Promise<boolean> {
  let query = db
    .from('payment_events')
    .select('id', { count: 'exact', head: true })
    .eq('plan_id', q.planId)
    .eq('kind', q.kind)
    .in('status', ['pending', 'sent', 'failed']);
  query = q.installmentId
    ? query.eq('installment_id', q.installmentId).eq('due_date', q.dueDate as string)
    : query.is('installment_id', null);
  const { count } = await query;
  return (count ?? 0) > 0;
}

export async function runReminderCycle(
  db: SupabaseClient,
  now: Date = new Date(),
  opts: CycleOptions = {}
): Promise<CycleSummary> {
  const dryRun = !!opts.dryRun;
  const planned: PlannedAction[] = [];
  const summary: CycleSummary = {
    scanned: 0,
    sent: 0,
    failed: 0,
    suspendDue: 0,
    accessSuspended: 0,
    accessRestored: 0,
    classStart: 0,
  };

  const tz = process.env.PAYMENTS_TIMEZONE?.trim() || DEFAULT_TIMEZONE;
  const sendHour = Number(process.env.PAYMENTS_REMINDER_HOUR ?? '9');
  const { date: today, hour } = localNow(now, tz);
  // Restores are not a message: retry them at any hour so a paid
  // student is never kept locked out until 9am.
  if (!dryRun) summary.accessRestored = await sweepRestores(db, now);
  // A dry run ignores the send hour: it only reports, it never messages.
  if (hour < sendHour && !dryRun) return { ...summary, skipped: 'before_send_hour' };

  // Per-account default grace.
  const { data: settingsRows } = await db
    .from('payment_settings')
    .select('account_id, grace_days, whatsapp_dial_codes, business_name');
  const accountSettings = new Map<string, AccountSettings>(
    (settingsRows ?? []).map((s) => [
      s.account_id as string,
      {
        grace: s.grace_days as number,
        dialCodes: (s.whatsapp_dial_codes as string[] | null)?.length
          ? (s.whatsapp_dial_codes as string[])
          : DEFAULT_DIAL_CODES,
        businessName: (s.business_name as string | null) || 'Edwhere Learning',
      },
    ])
  );
  const settingsFor = (accountId: string): AccountSettings =>
    accountSettings.get(accountId) ?? {
      grace: null,
      dialCodes: DEFAULT_DIAL_CODES,
      businessName: 'Edwhere Learning',
    };

  // Window: 2 days ahead … (max grace 3 + 1 suspend day) behind.
  const { data: installments, error } = await db
    .from('payment_installments')
    .select(
      `id, account_id, plan_id, seq, amount, due_date, razorpay_link_url,
       plan:student_payment_plans!inner(
         id, account_id, status, grace_days, class_start_date, access_suspended_at,
         contact:contacts(id, name, phone, email),
         course:payment_courses(title, currency)
       )`
    )
    .eq('status', 'pending')
    .gte('due_date', addDays(today, -60))
    .lte('due_date', addDays(today, 2))
    .eq('plan.status', 'active')
    .order('due_date', { ascending: true })
    .limit(BATCH);
  if (error) throw new Error(`payments cycle query failed: ${error.message}`);

  for (const inst of (installments ?? []) as unknown as InstallmentRow[]) {
    summary.scanned++;
    const plan = one(inst.plan);
    if (!plan || plan.status !== 'active') continue;
    const grace = clampGraceDays(
      plan.grace_days ?? settingsFor(inst.account_id).grace
    );
    const kind = reminderKindFor(inst.due_date, today, grace);
    if (!kind) continue;

    if (kind === 'suspend_due') {
      if (plan.access_suspended_at) continue; // already cut
      if (dryRun) {
        planned.push({
          type: 'suspend',
          kind: `suspend_due:${today}`,
          phone: maskPhone(one(plan.contact)?.phone ?? null),
          channel: 'lms',
          dueDate: inst.due_date,
          alreadyHandled: await claimExists(db, {
            planId: inst.plan_id, installmentId: inst.id, kind: `suspend_due:${today}`, dueDate: inst.due_date,
          }),
        });
        continue;
      }
      const claim = await claimEvent(db, {
        account_id: inst.account_id,
        plan_id: inst.plan_id,
        installment_id: inst.id,
        // One claim (3 attempts) per day until the LMS call succeeds.
        kind: `suspend_due:${today}`,
        due_date: inst.due_date,
        status: 'pending',
      });
      if (!claim) continue;
      summary.suspendDue++;
      try {
        const result = await suspendPlanAccess(
          db,
          inst.plan_id,
          `Installment due ${inst.due_date} unpaid`
        );
        await db
          .from('payment_events')
          .update({ status: 'sent', detail: result })
          .eq('id', claim.id);
        if (result.kind === 'changed') summary.accessSuspended++;
      } catch (err) {
        await settle(db, claim.id, {
          status: 'failed',
          error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
        });
        // Bad key / missing scope will not fix itself: stop retrying.
        if (err instanceof LmsAccessError && !err.retryable) {
          await db.from('payment_events').update({ attempts: MAX_ATTEMPTS }).eq('id', claim.id);
        }
        summary.failed++;
      }
      continue;
    }

    const contact = one(plan.contact);
    const course = one(plan.course);
    const templateKey = templateKeyFor(kind);
    if (!contact?.phone || !templateKey) continue;

    if (dryRun) {
      planned.push({
        type: 'reminder',
        kind,
        phone: maskPhone(contact.phone),
        channel: channelForPhone(contact.phone, settingsFor(inst.account_id).dialCodes),
        dueDate: inst.due_date,
        alreadyHandled: await claimExists(db, {
          planId: inst.plan_id, installmentId: inst.id, kind, dueDate: inst.due_date,
        }),
      });
      continue;
    }

    const claim = await claimEvent(db, {
      account_id: inst.account_id,
      plan_id: inst.plan_id,
      installment_id: inst.id,
      kind,
      due_date: inst.due_date,
      status: 'pending',
    });
    if (!claim) continue;

    try {
      const cfg = settingsFor(inst.account_id);
      const name = contact.name?.trim() || 'there';
      const courseTitle = course?.title ?? 'your course';
      const amount = formatAmount(Number(inst.amount), course?.currency ?? 'INR');
      const dueDate = formatDisplayDate(inst.due_date);
      // Email students can't scan a UPI QR: give them an online pay link.
      const payUrl =
        channelForPhone(contact.phone, cfg.dialCodes) === 'email'
          ? await ensureCardLink(db, {
              installmentId: inst.id,
              accountId: inst.account_id,
              seq: inst.seq,
              amount: Number(inst.amount),
              currency: course?.currency ?? 'INR',
              courseTitle,
              customerName: contact.name,
              customerPhone: contact.phone,
              existingUrl: inst.razorpay_link_url,
            }).catch(() => null)
          : null;
      const sent = await sendPaymentNotice(db, {
        accountId: inst.account_id,
        phone: contact.phone,
        contactName: contact.name,
        template: templateKey,
        bodyParams: [name, courseTitle, amount, dueDate],
        email: contact.email,
        dialCodes: cfg.dialCodes,
        emailContext: { name, course: courseTitle, amount, dueDate, payUrl, businessName: cfg.businessName },
      });
      await db
        .from('payment_events')
        .update({ status: 'sent', message_id: sent.messageId, detail: { channel: sent.channel } })
        .eq('id', claim.id);
      summary.sent++;
    } catch (err) {
      await settle(db, claim.id, {
        status: 'failed',
        error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      });
      summary.failed++;
    }
  }

  await sendClassStartReminders(db, today, summary, settingsFor, planned, dryRun);
  if (dryRun) summary.planned = planned;
  return summary;
}

/** "Class starts in 2 days" — one per plan. */
async function sendClassStartReminders(
  db: SupabaseClient,
  today: string,
  summary: CycleSummary,
  settingsFor: (accountId: string) => AccountSettings,
  planned: PlannedAction[],
  dryRun: boolean
) {
  const { data: plans, error } = await db
    .from('student_payment_plans')
    .select(
      `id, account_id, class_start_date,
       contact:contacts(id, name, phone, email),
       course:payment_courses(title, currency)`
    )
    .eq('status', 'active')
    .eq('class_start_date', addDays(today, 2))
    .limit(BATCH);
  if (error) {
    console.error('[payments] class-start query failed:', error.message);
    return;
  }

  for (const plan of (plans ?? []) as unknown as Array<{
    id: string;
    account_id: string;
    class_start_date: string;
    contact: ContactRow | ContactRow[] | null;
    course: { title: string } | { title: string }[] | null;
  }>) {
    const contact = one(plan.contact);
    const course = one(plan.course);
    if (!contact?.phone) continue;
    if (dryRun) {
      planned.push({
        type: 'class_start',
        kind: 'class_start',
        phone: maskPhone(contact.phone),
        channel: channelForPhone(contact.phone, settingsFor(plan.account_id).dialCodes),
        dueDate: plan.class_start_date,
        alreadyHandled: await claimExists(db, {
          planId: plan.id, installmentId: null, kind: 'class_start', dueDate: null,
        }),
      });
      continue;
    }
    const claim = await claimEvent(db, {
      account_id: plan.account_id,
      plan_id: plan.id,
      installment_id: null,
      kind: 'class_start',
      due_date: null,
      status: 'pending',
    });
    if (!claim) continue;
    try {
      const cfg = settingsFor(plan.account_id);
      const name = contact.name?.trim() || 'there';
      const courseTitle = course?.title ?? 'your course';
      const startDate = formatDisplayDate(plan.class_start_date);
      const sent = await sendPaymentNotice(db, {
        accountId: plan.account_id,
        phone: contact.phone,
        contactName: contact.name,
        template: 'class_start',
        bodyParams: [name, courseTitle, startDate],
        email: contact.email,
        dialCodes: cfg.dialCodes,
        emailContext: { name, course: courseTitle, amount: '', startDate, businessName: cfg.businessName },
      });
      await db
        .from('payment_events')
        .update({ status: 'sent', message_id: sent.messageId, detail: { channel: sent.channel } })
        .eq('id', claim.id);
      summary.classStart++;
    } catch (err) {
      await settle(db, claim.id, {
        status: 'failed',
        error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      });
      summary.failed++;
    }
  }
}
