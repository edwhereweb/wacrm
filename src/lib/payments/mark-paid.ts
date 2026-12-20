// ============================================================
// Settle one installment. Shared by the marketer's "Mark paid"
// (static QR) and the Razorpay webhook so both behave identically:
// compare-and-set to paid, issue an invoice number, audit event,
// complete the plan when nothing is left, then send the
// confirmation (invoice PDF when possible).
// Callers must have authorised the action; `db` is service-role.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { invoiceUrl } from '@/lib/payments/invoice'
import { restorePlanAccessIfCurrent } from '@/lib/payments/lms-access'
import { loadDialCodes, sendPaymentNotice } from '@/lib/payments/notify'
import { formatAmount } from '@/lib/payments/schedule'

type One<T> = T | T[] | null
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v)

export interface MarkPaidInput {
  accountId: string
  installmentId: string
  actorId: string | null
  paymentRef: string | null
  source: 'manual' | 'razorpay'
  razorpayPaymentId?: string | null
}

export type MarkPaidResult =
  | {
      ok: true
      planCompleted: boolean
      invoiceNumber: string | null
      confirmation: 'sent' | 'failed' | 'skipped'
    }
  | { ok: false; reason: 'not_pending' }

export async function markInstallmentPaid(
  db: SupabaseClient,
  input: MarkPaidInput
): Promise<MarkPaidResult> {
  // Compare-and-set: only a still-pending installment can be paid, so a
  // double click or a webhook retry can never settle (or message) twice.
  const { data: inst } = await db
    .from('payment_installments')
    .update({
      status: 'paid',
      paid_at: new Date().toISOString(),
      paid_by: input.actorId,
      payment_ref: input.paymentRef,
      paid_via: input.source,
      razorpay_payment_id: input.razorpayPaymentId ?? null,
    })
    .eq('id', input.installmentId)
    .eq('account_id', input.accountId)
    .eq('status', 'pending')
    .select('id, plan_id, seq, amount, due_date')
    .maybeSingle()
  if (!inst) return { ok: false, reason: 'not_pending' }

  // Invoice number (best-effort: a missing RPC must not undo a payment).
  let invoiceNumber: string | null = null
  const { data: inv, error: invErr } = await db.rpc(
    'next_payment_invoice_number',
    { p_account_id: input.accountId }
  )
  if (!invErr && typeof inv === 'string') {
    const { error } = await db
      .from('payment_installments')
      .update({ invoice_number: inv })
      .eq('id', inst.id)
    if (!error) invoiceNumber = inv
  } else if (invErr) {
    console.error('[payments] invoice number failed:', invErr.message)
  }

  await db.from('payment_events').insert({
    account_id: input.accountId,
    plan_id: inst.plan_id,
    installment_id: inst.id,
    kind: 'marked_paid',
    due_date: inst.due_date,
    status: 'recorded',
    actor_id: input.actorId,
    detail: {
      source: input.source,
      payment_ref: input.paymentRef,
      razorpay_payment_id: input.razorpayPaymentId ?? null,
      invoice_number: invoiceNumber,
    },
  })

  const { count: remaining } = await db
    .from('payment_installments')
    .select('id', { count: 'exact', head: true })
    .eq('plan_id', inst.plan_id)
    .eq('status', 'pending')
  const planCompleted = remaining === 0
  if (planCompleted) {
    await db
      .from('student_payment_plans')
      .update({ status: 'completed' })
      .eq('id', inst.plan_id)
  }

  // Paying the overdue installment lifts the suspension (never throws).
  await restorePlanAccessIfCurrent(db, inst.plan_id, input.actorId)

  const confirmation = await sendConfirmation(db, input, inst, invoiceNumber)
  return { ok: true, planCompleted, invoiceNumber, confirmation }
}

async function sendConfirmation(
  db: SupabaseClient,
  input: MarkPaidInput,
  inst: { id: string; plan_id: string; amount: number | string; due_date: string },
  invoiceNumber: string | null
): Promise<'sent' | 'failed' | 'skipped'> {
  const { data: plan } = await db
    .from('student_payment_plans')
    .select(
      'contact:contacts(name, phone, email), course:payment_courses(title, currency)'
    )
    .eq('id', inst.plan_id)
    .maybeSingle()
  const contact = one(
    plan?.contact as One<{ name: string | null; phone: string | null; email: string | null }>
  )
  const course = one(plan?.course as One<{ title: string; currency: string }>)
  if (!contact?.phone) return 'skipped'

  const { data: ev } = await db
    .from('payment_events')
    .insert({
      account_id: input.accountId,
      plan_id: inst.plan_id,
      installment_id: inst.id,
      kind: 'paid_confirmation',
      due_date: inst.due_date,
      status: 'pending',
      actor_id: input.actorId,
    })
    .select('id')
    .single()

  const bodyParams = [
    contact.name?.trim() || 'there',
    formatAmount(Number(inst.amount), course?.currency ?? 'INR'),
    course?.title ?? 'your course',
  ]
  const url = invoiceNumber ? invoiceUrl(inst.id) : null
  const [dialCodes, { data: biz }] = await Promise.all([
    loadDialCodes(db, input.accountId),
    db.from('payment_settings').select('business_name').eq('account_id', input.accountId).maybeSingle(),
  ])
  const base = {
    accountId: input.accountId,
    phone: contact.phone,
    contactName: contact.name,
    bodyParams,
    email: contact.email,
    dialCodes,
    emailContext: {
      name: bodyParams[0],
      course: bodyParams[2],
      amount: bodyParams[1],
      invoiceUrl: url,
      businessName: (biz?.business_name as string | null) || 'Edwhere Learning',
    },
  }

  let lastError = ''
  // Prefer the invoice template; fall back to the plain confirmation if
  // it isn't approved yet or the send is rejected.
  const attempts = url
    ? [
        { template: 'paid_invoice' as const, headerMediaUrl: url },
        { template: 'paid_confirmation' as const },
      ]
    : [{ template: 'paid_confirmation' as const }]
  for (const attempt of attempts) {
    try {
      const sent = await sendPaymentNotice(db, { ...base, ...attempt })
      if (ev) {
        await db
          .from('payment_events')
          .update({
            status: 'sent',
            message_id: sent.messageId,
            detail: { template: attempt.template, channel: sent.channel },
          })
          .eq('id', ev.id)
      }
      return 'sent'
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  if (ev) {
    await db
      .from('payment_events')
      .update({ status: 'failed', error: lastError.slice(0, 500) })
      .eq('id', ev.id)
  }
  return 'failed'
}
