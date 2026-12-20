import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { bad, isUuid, readJson } from '@/lib/payments/api'
import { sendPaymentTemplate } from '@/lib/payments/notify'
import { formatAmount } from '@/lib/payments/schedule'

type One<T> = T | T[] | null
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v)

/**
 * POST /api/payments/installments/:id/pay (agent+)
 * Static-QR payments can't be auto-detected, so a marketer marks the
 * installment paid (with the UPI/transaction ref). That records the
 * audit event, completes the plan when nothing is left, and sends the
 * "payment received" WhatsApp template (best-effort — failure is
 * reported, never rolls back the payment).
 * { payment_ref?: string }
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    if (!isUuid(id)) return bad('Invalid installment id', 404)
    const { supabase, accountId, userId } = await requireRole('agent')
    const body = await readJson(request)
    const ref =
      typeof body?.payment_ref === 'string' && body.payment_ref.trim()
        ? body.payment_ref.trim().slice(0, 200)
        : null

    // Compare-and-set: only a still-pending installment can be paid,
    // so a double click can't send two confirmations.
    const { data: inst } = await supabase
      .from('payment_installments')
      .update({
        status: 'paid',
        paid_at: new Date().toISOString(),
        paid_by: userId,
        payment_ref: ref,
      })
      .eq('id', id)
      .eq('account_id', accountId)
      .eq('status', 'pending')
      .select('id, plan_id, amount, due_date')
      .maybeSingle()
    if (!inst) return bad('Pending installment not found', 404)

    await supabase.from('payment_events').insert({
      account_id: accountId,
      plan_id: inst.plan_id,
      installment_id: id,
      kind: 'marked_paid',
      due_date: inst.due_date,
      status: 'recorded',
      actor_id: userId,
      detail: { payment_ref: ref },
    })

    const { count: remaining } = await supabase
      .from('payment_installments')
      .select('id', { count: 'exact', head: true })
      .eq('plan_id', inst.plan_id)
      .eq('status', 'pending')
    if (remaining === 0) {
      await supabase
        .from('student_payment_plans')
        .update({ status: 'completed' })
        .eq('id', inst.plan_id)
    }

    // Confirmation message (best-effort).
    let confirmation: 'sent' | 'failed' | 'skipped' = 'skipped'
    const { data: plan } = await supabase
      .from('student_payment_plans')
      .select('contact:contacts(name, phone), course:payment_courses(title, currency)')
      .eq('id', inst.plan_id)
      .maybeSingle()
    const contact = one(plan?.contact as One<{ name: string | null; phone: string | null }>)
    const course = one(plan?.course as One<{ title: string; currency: string }>)
    if (contact?.phone) {
      const db = supabaseAdmin()
      const { data: ev } = await db
        .from('payment_events')
        .insert({
          account_id: accountId,
          plan_id: inst.plan_id,
          installment_id: id,
          kind: 'paid_confirmation',
          due_date: inst.due_date,
          status: 'pending',
          actor_id: userId,
        })
        .select('id')
        .single()
      try {
        const sent = await sendPaymentTemplate(db, {
          accountId,
          phone: contact.phone,
          contactName: contact.name,
          template: 'paid_confirmation',
          bodyParams: [
            contact.name?.trim() || 'there',
            formatAmount(Number(inst.amount), course?.currency ?? 'INR'),
            course?.title ?? 'your course',
          ],
        })
        if (ev) await db.from('payment_events').update({ status: 'sent', message_id: sent.messageId }).eq('id', ev.id)
        confirmation = 'sent'
      } catch (err) {
        if (ev) {
          await db
            .from('payment_events')
            .update({ status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 500) })
            .eq('id', ev.id)
        }
        confirmation = 'failed'
      }
    }

    return NextResponse.json({ ok: true, plan_completed: remaining === 0, confirmation })
  } catch (err) {
    return toErrorResponse(err)
  }
}
