import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { bad } from '@/lib/payments/api'
import { toCsv } from '@/lib/payments/csv'
import { DEFAULT_TIMEZONE, localNow } from '@/lib/payments/schedule'
import { currentMonth, isMonth, monthRange } from '@/lib/payments/summary'

const LIMIT = 5000

type One<T> = T | T[] | null
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v)

/**
 * GET /api/payments/export?month=YYYY-MM  (or ?month=all)
 * CSV of installments due in the month (default this month), one row each.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const tz = process.env.PAYMENTS_TIMEZONE?.trim() || DEFAULT_TIMEZONE
    const param = new URL(request.url).searchParams.get('month')
    const all = param === 'all'
    if (param && !all && !isMonth(param)) return bad('month must be YYYY-MM or all')
    const month = all ? null : (param ?? currentMonth(new Date(), tz))

    let q = supabase
      .from('payment_installments')
      .select(
        `seq, amount, due_date, original_due_date, status, paid_at, payment_ref, paid_via, invoice_number, extension_count,
         plan:student_payment_plans!inner(plan_label, status, access_suspended_at,
           contact:contacts(name, phone, email),
           course:payment_courses(title))`,
      )
      .eq('account_id', accountId)
      .order('due_date', { ascending: true })
      .limit(LIMIT)
    if (month) {
      const { from, to } = monthRange(month)
      q = q.gte('due_date', from).lt('due_date', to)
    }
    const { data, error } = await q
    if (error) return bad(error.message, 500)

    const today = localNow(new Date(), tz).date
    const rows = (data ?? []).map((r) => {
      const plan = one(r.plan as One<{
        plan_label: string
        status: string
        access_suspended_at: string | null
        contact: One<{ name: string | null; phone: string | null; email: string | null }>
        course: One<{ title: string }>
      }>)
      const contact = one(plan?.contact ?? null)
      const overdue = r.status === 'pending' && (r.due_date as string) < today
      return [
        contact?.name ?? '',
        contact?.phone ?? '',
        contact?.email ?? '',
        one(plan?.course ?? null)?.title ?? '',
        plan?.plan_label ?? '',
        r.seq,
        r.amount,
        r.due_date,
        r.original_due_date,
        overdue ? 'overdue' : r.status,
        r.paid_at ?? '',
        r.paid_via ?? '',
        r.payment_ref ?? '',
        r.invoice_number ?? '',
        r.extension_count,
        plan?.status ?? '',
        plan?.access_suspended_at ? 'yes' : '',
      ]
    })
    const csv = toCsv(
      ['Student', 'Phone', 'Email', 'Course', 'Plan', 'Installment', 'Amount', 'Due date', 'Original due date',
        'Status', 'Paid at', 'Method', 'Reference', 'Invoice', 'Extensions', 'Plan status', 'Access suspended'],
      rows,
    )
    return new Response('\ufeff' + csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="payments-${month ?? 'all'}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
