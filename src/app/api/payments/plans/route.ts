import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  bad,
  intInRange,
  isIsoDate,
  isUuid,
  positiveMoney,
  readJson,
} from '@/lib/payments/api'
import {
  buildInstallments,
  clampGraceDays,
  DEFAULT_TIMEZONE,
  installmentState,
  localNow,
} from '@/lib/payments/schedule'
import { invoiceUrl } from '@/lib/payments/invoice'
import { isRazorpayConfigured } from '@/lib/payments/razorpay'
import { isEmailConfigured } from '@/lib/payments/email'
import { loadDialCodes } from '@/lib/payments/notify'
import { channelForPhone } from '@/lib/payments/region'

/**
 * GET /api/payments/plans?status=active|completed|cancelled|all
 * The tracker: every student plan with its installments and a
 * computed state (upcoming / due_today / overdue / suspend_due / paid).
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const status = new URL(request.url).searchParams.get('status') ?? 'active'

    let q = supabase
      .from('student_payment_plans')
      .select(
        `id, plan_label, total_amount, class_start_date, grace_days, status, is_custom, notes, created_at, access_suspended_at,
         contact:contacts(id, name, phone),
         course:payment_courses(id, title, currency),
         installments:payment_installments(id, seq, amount, due_date, original_due_date, status, paid_at, payment_ref, extension_count, paid_via, invoice_number, razorpay_link_url)`,
      )
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(300)
    if (status !== 'all') q = q.eq('status', status)
    const { data, error } = await q
    if (error) return bad(error.message, 500)

    const { data: settings } = await supabase
      .from('payment_settings')
      .select('grace_days')
      .eq('account_id', accountId)
      .maybeSingle()
    const today = localNow(new Date(), process.env.PAYMENTS_TIMEZONE?.trim() || DEFAULT_TIMEZONE).date

    // Recent failed reminders per plan, so staff can see a student is NOT
    // being reached (template not approved, no email, LMS down…).
    const failures = new Map<string, { count: number; kind: string; error: string | null; at: string }>()
    const planIds = (data ?? []).map((p) => p.id as string)
    if (planIds.length) {
      const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString()
      const { data: failed } = await supabase
        .from('payment_events')
        .select('plan_id, kind, error, created_at')
        .eq('account_id', accountId)
        .eq('status', 'failed')
        .in('plan_id', planIds)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
      for (const f of failed ?? []) {
        const cur = failures.get(f.plan_id as string)
        if (cur) cur.count++
        else failures.set(f.plan_id as string, { count: 1, kind: f.kind as string, error: f.error as string | null, at: f.created_at as string })
      }
    }

    const plans = (data ?? []).map((p) => {
      const grace = clampGraceDays(p.grace_days ?? settings?.grace_days ?? null)
      const installments = [...((p.installments as {
        id: string; seq: number; amount: number; due_date: string
        status: 'pending' | 'paid' | 'cancelled'
      }[]) ?? [])]
        .sort((a, b) => a.seq - b.seq)
        .map((i) => ({
          ...i,
          state: installmentState(i.status, i.due_date, today, grace),
          invoice_url:
            i.status === 'paid' && (i as { invoice_number?: string | null }).invoice_number
              ? invoiceUrl(i.id)
              : null,
        }))
      return { ...p, installments, grace_days_effective: grace, failed_reminders: failures.get(p.id) ?? null }
    })
    return NextResponse.json({ today, plans, razorpay_enabled: isRazorpayConfigured() })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/payments/plans (agent+) — the counselor picks the plan.
 * { contact_id, course_id, class_start_date,
 *   plan_option_id            // a standard plan, OR
 *   custom: { label, total_amount, installment_count, interval_months? },
 *   first_due_date?  // defaults to class_start_date
 *   grace_days?      // 0..3, defaults to the account setting
 *   notes? }
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const body = await readJson(request)
    if (!body) return bad('Invalid request body')

    if (!isUuid(body.contact_id)) return bad('contact_id is required')
    if (!isUuid(body.course_id)) return bad('course_id is required')
    if (!isIsoDate(body.class_start_date)) return bad('class_start_date must be YYYY-MM-DD')
    const firstDue = body.first_due_date == null ? body.class_start_date : body.first_due_date
    if (!isIsoDate(firstDue)) return bad('first_due_date must be YYYY-MM-DD')
    let grace: number | null = null
    if (body.grace_days != null) {
      grace = intInRange(body.grace_days, 0, 3)
      if (grace === null) return bad('grace_days must be 0–3')
    }

    const [{ data: contact }, { data: course }] = await Promise.all([
      supabase.from('contacts').select('id, phone, email').eq('id', body.contact_id).eq('account_id', accountId).maybeSingle(),
      supabase.from('payment_courses').select('id').eq('id', body.course_id).eq('account_id', accountId).maybeSingle(),
    ])
    if (!contact) return bad('Contact not found', 404)
    if (!course) return bad('Course not found', 404)
    if (!contact.phone) return bad('Contact has no phone number — reminders need WhatsApp')

    let label: string, total: number, count: number, interval: number
    let planOptionId: string | null = null
    let isCustom = false
    if (isUuid(body.plan_option_id)) {
      const { data: opt } = await supabase
        .from('payment_plan_options')
        .select('id, label, total_amount, installment_count, interval_months, is_active')
        .eq('id', body.plan_option_id)
        .eq('course_id', body.course_id)
        .eq('account_id', accountId)
        .maybeSingle()
      if (!opt || !opt.is_active) return bad('Plan option not found', 404)
      label = opt.label
      total = Number(opt.total_amount)
      count = opt.installment_count
      interval = opt.interval_months
      planOptionId = opt.id
    } else if (body.custom && typeof body.custom === 'object') {
      const c = body.custom as Record<string, unknown>
      const l = typeof c.label === 'string' ? c.label.trim() : ''
      const t = positiveMoney(c.total_amount)
      const n = intInRange(c.installment_count, 1, 24)
      const iv = c.interval_months == null ? 1 : intInRange(c.interval_months, 1, 12)
      if (!l || t === null || n === null || iv === null) {
        return bad('custom plan needs label, total_amount and installment_count (1–24)')
      }
      label = l; total = t; count = n; interval = iv; isCustom = true
    } else {
      return bad('Provide plan_option_id or a custom plan')
    }

    const { data: plan, error } = await supabase
      .from('student_payment_plans')
      .insert({
        account_id: accountId,
        contact_id: contact.id,
        course_id: body.course_id,
        plan_option_id: planOptionId,
        plan_label: label,
        total_amount: total,
        class_start_date: body.class_start_date,
        grace_days: grace,
        is_custom: isCustom,
        notes: typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null,
        created_by: userId,
      })
      .select('id')
      .single()
    if (error || !plan) return bad(error?.message ?? 'Failed to create plan', 500)

    const rows = buildInstallments({
      total,
      count,
      firstDueDate: firstDue,
      intervalMonths: interval,
    }).map((i) => ({
      account_id: accountId,
      plan_id: plan.id,
      seq: i.seq,
      amount: i.amount,
      due_date: i.dueDate,
      original_due_date: i.dueDate,
    }))
    const { error: instErr } = await supabase.from('payment_installments').insert(rows)
    if (instErr) {
      await supabase.from('student_payment_plans').delete().eq('id', plan.id)
      return bad(instErr.message, 500)
    }

    await supabase.from('payment_events').insert({
      account_id: accountId,
      plan_id: plan.id,
      kind: 'plan_created',
      status: 'recorded',
      actor_id: userId,
      detail: { label, total, count, custom: isCustom },
    })
    // Non-WhatsApp regions are reminded by email: warn now, not at the first reminder.
    const warnings: string[] = []
    if (channelForPhone(contact.phone, await loadDialCodes(supabase, accountId)) === 'email') {
      if (!contact.email) warnings.push('This student is outside the WhatsApp regions and has no email on file — reminders cannot be sent.')
      else if (!isEmailConfigured()) warnings.push('This student will be reminded by email, but email (SMTP) is not configured on the server.')
    }
    return NextResponse.json({ id: plan.id, warnings }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
