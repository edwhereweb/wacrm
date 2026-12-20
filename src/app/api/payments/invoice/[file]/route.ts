import { supabaseAdmin } from '@/lib/automations/admin-client'
import { buildInvoicePdf, verifyInvoiceToken } from '@/lib/payments/invoice'
import { isUuid } from '@/lib/payments/api'

type One<T> = T | T[] | null
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v)

/**
 * GET /api/payments/invoice/<installmentId>.pdf?t=<hmac>
 * Unauthenticated on purpose: WhatsApp's servers fetch it. The HMAC
 * token grants this one invoice, and only after the installment is paid.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params
  const id = file.replace(/\.pdf$/i, '')
  const token = new URL(request.url).searchParams.get('t')
  if (!isUuid(id) || !verifyInvoiceToken(id, token)) {
    return new Response('Not found', { status: 404 })
  }

  const db = supabaseAdmin()
  const { data: inst } = await db
    .from('payment_installments')
    .select(
      `id, seq, amount, status, paid_at, payment_ref, paid_via, invoice_number, account_id, plan_id,
       plan:student_payment_plans(plan_label, total_amount,
         contact:contacts(name, phone),
         course:payment_courses(title, currency))`,
    )
    .eq('id', id)
    .maybeSingle()
  if (!inst || inst.status !== 'paid' || !inst.invoice_number) {
    return new Response('Not found', { status: 404 })
  }

  const plan = one(inst.plan as One<{
    plan_label: string
    total_amount: number | string
    contact: One<{ name: string | null; phone: string | null }>
    course: One<{ title: string; currency: string }>
  }>)
  const contact = one(plan?.contact ?? null)
  const course = one(plan?.course ?? null)

  const [{ data: siblings }, { data: settings }] = await Promise.all([
    db.from('payment_installments').select('amount, status').eq('plan_id', inst.plan_id).neq('status', 'cancelled'),
    db.from('payment_settings').select('business_name, business_address, business_tax_id, gst_rate, gst_split').eq('account_id', inst.account_id).maybeSingle(),
  ])
  const all = siblings ?? []
  const paidToDate = all.filter((s) => s.status === 'paid').reduce((a, s) => a + Number(s.amount), 0)

  const pdf = await buildInvoicePdf({
    invoiceNumber: inst.invoice_number as string,
    paidAt: new Date((inst.paid_at as string) ?? Date.now()),
    seller: {
      name: settings?.business_name || 'Edwhere Learning',
      address: settings?.business_address ?? null,
      taxId: settings?.business_tax_id ?? null,
    },
    student: { name: contact?.name || contact?.phone || 'Student', phone: contact?.phone ?? null },
    course: course?.title ?? 'Course',
    planLabel: plan?.plan_label ?? '',
    installmentSeq: inst.seq as number,
    installmentCount: all.length,
    amount: Number(inst.amount),
    currency: course?.currency ?? 'INR',
    planTotal: Number(plan?.total_amount ?? 0),
    paidToDate,
    paymentRef: (inst.payment_ref as string | null) ?? null,
    paidVia: (inst.paid_via as 'manual' | 'razorpay' | null) ?? null,
    gstRate: Number(settings?.gst_rate ?? 0),
    gstSplit: settings?.gst_split === 'cgst_sgst' ? 'cgst_sgst' : 'igst',
  })
  return new Response(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${inst.invoice_number}.pdf"`,
      'Cache-Control': 'private, max-age=300',
    },
  })
}
