import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { bad, isUuid } from '@/lib/payments/api'
import { ensureCardLink } from '@/lib/payments/card-link'
import { loadDialCodes, sendPaymentNotice } from '@/lib/payments/notify'
import { isRazorpayConfigured } from '@/lib/payments/razorpay'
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
         plan:student_payment_plans(status, contact:contacts(name, phone, email), course:payment_courses(title, currency))`,
      )
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    const plan = one(inst?.plan as One<{
      status: string
      contact: One<{ name: string | null; phone: string | null; email: string | null }>
      course: One<{ title: string; currency: string }>
    }>)
    if (!inst || inst.status !== 'pending' || plan?.status !== 'active') {
      return bad('Pending installment not found', 404)
    }
    const contact = one(plan.contact)
    const course = one(plan.course)

    const admin = supabaseAdmin()
    const url = await ensureCardLink(admin, {
      installmentId: inst.id,
      accountId,
      seq: inst.seq,
      amount: Number(inst.amount),
      currency: course?.currency ?? 'INR',
      courseTitle: course?.title ?? 'Course',
      customerName: contact?.name ?? null,
      customerPhone: contact?.phone ?? null,
      existingUrl: inst.razorpay_link_url as string | null,
    })
    if (!url) return bad('Razorpay is not configured on this server', 503)

    let sent = false
    let sendError: string | null = null
    let channel: string | null = null
    if (contact?.phone) {
      try {
        const name = contact.name?.trim() || 'there'
        const courseTitle = course?.title ?? 'your course'
        const amount = formatAmount(Number(inst.amount), course?.currency ?? 'INR')
        const { data: biz } = await admin
          .from('payment_settings')
          .select('business_name')
          .eq('account_id', accountId)
          .maybeSingle()
        const result = await sendPaymentNotice(admin, {
          accountId,
          phone: contact.phone,
          contactName: contact.name,
          template: 'card_link',
          bodyParams: [name, courseTitle, amount, url],
          email: contact.email,
          dialCodes: await loadDialCodes(admin, accountId),
          emailContext: {
            name,
            course: courseTitle,
            amount,
            payUrl: url,
            businessName: (biz?.business_name as string | null) || 'Edwhere Learning',
          },
        })
        sent = true
        channel = result.channel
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
      detail: { sent, channel, error: sendError, link_url: url },
    })
    return NextResponse.json({ url, sent, channel, error: sendError })
  } catch (err) {
    return toErrorResponse(err)
  }
}
