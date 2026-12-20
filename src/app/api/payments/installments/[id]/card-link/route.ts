import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { bad, isUuid } from '@/lib/payments/api'
import { sendPaymentTemplate } from '@/lib/payments/notify'
import { createPaymentLink, isRazorpayConfigured } from '@/lib/payments/razorpay'
import { formatAmount } from '@/lib/payments/schedule'

type One<T> = T | T[] | null
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v)

/**
 * POST /api/payments/installments/:id/card-link (agent+)
 * For students who ask to pay by card: creates (or reuses) a Razorpay
 * payment link for this installment and WhatsApps it. The Razorpay
 * webhook marks it paid automatically. The link is returned too, so the
 * marketer can copy it if the WhatsApp send fails.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    if (!isUuid(id)) return bad('Invalid installment id', 404)
    const { supabase, accountId, userId } = await requireRole('agent')
    if (!isRazorpayConfigured()) return bad('Razorpay is not configured on this server', 503)

    const { data: inst } = await supabase
      .from('payment_installments')
      .select(
        `id, plan_id, seq, amount, due_date, status, razorpay_link_id, razorpay_link_url,
         plan:student_payment_plans(status, contact:contacts(name, phone), course:payment_courses(title, currency))`,
      )
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    const plan = one(inst?.plan as One<{
      status: string
      contact: One<{ name: string | null; phone: string | null }>
      course: One<{ title: string; currency: string }>
    }>)
    if (!inst || inst.status !== 'pending' || plan?.status !== 'active') {
      return bad('Pending installment not found', 404)
    }
    const contact = one(plan.contact)
    const course = one(plan.course)

    let url = inst.razorpay_link_url as string | null
    if (!url) {
      const link = await createPaymentLink({
        installmentId: inst.id,
        accountId,
        amount: Number(inst.amount),
        currency: course?.currency ?? 'INR',
        description: `${course?.title ?? 'Course'} - installment ${inst.seq}`,
        customerName: contact?.name ?? null,
        customerPhone: contact?.phone ?? null,
      })
      url = link.shortUrl
      await supabase
        .from('payment_installments')
        .update({ razorpay_link_id: link.id, razorpay_link_url: link.shortUrl })
        .eq('id', id)
        .is('razorpay_link_id', null)
    }

    let sent = false
    let sendError: string | null = null
    if (contact?.phone) {
      try {
        await sendPaymentTemplate(supabaseAdmin(), {
          accountId,
          phone: contact.phone,
          contactName: contact.name,
          template: 'card_link',
          bodyParams: [
            contact.name?.trim() || 'there',
            course?.title ?? 'your course',
            formatAmount(Number(inst.amount), course?.currency ?? 'INR'),
            url,
          ],
        })
        sent = true
      } catch (err) {
        sendError = err instanceof Error ? err.message : String(err)
      }
    }
    await supabase.from('payment_events').insert({
      account_id: accountId,
      plan_id: inst.plan_id,
      installment_id: id,
      kind: 'card_link_sent',
      due_date: inst.due_date,
      status: 'recorded',
      actor_id: userId,
      detail: { sent, error: sendError, link_url: url },
    })
    return NextResponse.json({ url, sent, error: sendError })
  } catch (err) {
    return toErrorResponse(err)
  }
}
