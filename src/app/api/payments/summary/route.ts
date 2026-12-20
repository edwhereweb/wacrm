import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { bad } from '@/lib/payments/api'
import { addDays, DEFAULT_TIMEZONE, localNow } from '@/lib/payments/schedule'
import {
  currentMonth,
  isMonth,
  monthRange,
  summarize,
  type SummaryRow,
} from '@/lib/payments/summary'

const LIMIT = 5000

type One<T> = T | T[] | null
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v)

/**
 * GET /api/payments/summary?month=YYYY-MM (default: this month)
 * Collections overview for the account. Members may read.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const tz = process.env.PAYMENTS_TIMEZONE?.trim() || DEFAULT_TIMEZONE
    const param = new URL(request.url).searchParams.get('month')
    if (param && !isMonth(param)) return bad('month must be YYYY-MM')
    const month = param ?? currentMonth(new Date(), tz)
    const { from, to } = monthRange(month)
    // Paid rows are matched on a padded window, then bucketed in JS by the
    // business-timezone month (the DB clock is UTC).
    const paidFrom = `${addDays(from, -2)}T00:00:00Z`
    const paidTo = `${addDays(to, 2)}T00:00:00Z`

    const { data, error } = await supabase
      .from('payment_installments')
      .select(
        'amount, status, due_date, paid_at, paid_via, plan:student_payment_plans!inner(status, course:payment_courses(id, title))',
      )
      .eq('account_id', accountId)
      .or(
        `status.eq.pending,and(status.eq.paid,paid_at.gte.${paidFrom},paid_at.lt.${paidTo}),and(due_date.gte.${from},due_date.lt.${to})`,
      )
      .limit(LIMIT)
    if (error) return bad(error.message, 500)

    const rows: SummaryRow[] = []
    for (const r of data ?? []) {
      const plan = one(r.plan as One<{ status: string; course: One<{ id: string; title: string }> }>)
      // Cancelled plans no longer count as outstanding.
      if (!plan || plan.status === 'cancelled') continue
      const course = one(plan.course)
      rows.push({
        course_id: course?.id ?? 'unknown',
        course_title: course?.title ?? 'Unknown course',
        amount: Number(r.amount),
        status: r.status as SummaryRow['status'],
        due_date: r.due_date as string,
        paid_at: r.paid_at as string | null,
        paid_via: r.paid_via as SummaryRow['paid_via'],
      })
    }

    const { count: suspended } = await supabase
      .from('student_payment_plans')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'active')
      .not('access_suspended_at', 'is', null)

    const today = localNow(new Date(), tz).date
    return NextResponse.json({
      ...summarize(rows, { month, today, timeZone: tz }),
      suspendedStudents: suspended ?? 0,
      truncated: (data?.length ?? 0) >= LIMIT,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
