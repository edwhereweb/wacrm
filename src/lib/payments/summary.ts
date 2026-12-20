// ============================================================
// Collections overview — pure aggregation over installment rows.
// Dates are business-timezone 'YYYY-MM-DD' strings (see schedule.ts).
// ============================================================

import { addDays, addMonths, localNow } from '@/lib/payments/schedule'

export interface SummaryRow {
  course_id: string
  course_title: string
  amount: number
  status: 'pending' | 'paid' | 'cancelled'
  due_date: string
  paid_at: string | null
  paid_via: 'manual' | 'razorpay' | null
}

export interface CourseTotals {
  courseId: string
  title: string
  collected: number
  outstanding: number
  overdue: number
}

export interface PaymentsSummary {
  month: string
  /** Money received in the month, by the day it was marked paid. */
  collected: { amount: number; count: number; qr: number; razorpay: number }
  /** Installments that fell due in the month: how much of it is in. */
  dueInMonth: { total: number; paid: number; rate: number | null }
  outstanding: { amount: number; count: number }
  overdue: { amount: number; count: number }
  upcoming7d: { amount: number; count: number }
  byCourse: CourseTotals[]
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** 'YYYY-MM' for a timestamp in the business timezone. */
export function monthOf(ts: string, timeZone?: string): string {
  return localNow(new Date(ts), timeZone).date.slice(0, 7)
}

export function currentMonth(now: Date = new Date(), timeZone?: string): string {
  return localNow(now, timeZone).date.slice(0, 7)
}

/** [first day, first day of next month) for a 'YYYY-MM'. */
export function monthRange(month: string): { from: string; to: string } {
  const from = `${month}-01`
  return { from, to: addMonths(from, 1) }
}

export function isMonth(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v)
}

export function summarize(
  rows: SummaryRow[],
  opts: { month: string; today: string; timeZone?: string }
): PaymentsSummary {
  const { from, to } = monthRange(opts.month)
  const out: PaymentsSummary = {
    month: opts.month,
    collected: { amount: 0, count: 0, qr: 0, razorpay: 0 },
    dueInMonth: { total: 0, paid: 0, rate: null },
    outstanding: { amount: 0, count: 0 },
    overdue: { amount: 0, count: 0 },
    upcoming7d: { amount: 0, count: 0 },
    byCourse: [],
  }
  const courses = new Map<string, CourseTotals>()
  const course = (r: SummaryRow) => {
    let c = courses.get(r.course_id)
    if (!c) {
      c = { courseId: r.course_id, title: r.course_title, collected: 0, outstanding: 0, overdue: 0 }
      courses.set(r.course_id, c)
    }
    return c
  }
  const horizon = addDays(opts.today, 7)

  for (const r of rows) {
    if (r.status === 'cancelled') continue
    const amount = Number(r.amount)

    if (r.status === 'paid' && r.paid_at && monthOf(r.paid_at, opts.timeZone) === opts.month) {
      out.collected.amount += amount
      out.collected.count++
      if (r.paid_via === 'razorpay') out.collected.razorpay += amount
      else out.collected.qr += amount
      course(r).collected += amount
    }

    if (r.due_date >= from && r.due_date < to) {
      out.dueInMonth.total += amount
      if (r.status === 'paid') out.dueInMonth.paid += amount
    }

    if (r.status === 'pending') {
      out.outstanding.amount += amount
      out.outstanding.count++
      course(r).outstanding += amount
      if (r.due_date < opts.today) {
        out.overdue.amount += amount
        out.overdue.count++
        course(r).overdue += amount
      } else if (r.due_date <= horizon) {
        out.upcoming7d.amount += amount
        out.upcoming7d.count++
      }
    }
  }

  out.collected.amount = r2(out.collected.amount)
  out.collected.qr = r2(out.collected.qr)
  out.collected.razorpay = r2(out.collected.razorpay)
  out.dueInMonth.total = r2(out.dueInMonth.total)
  out.dueInMonth.paid = r2(out.dueInMonth.paid)
  out.dueInMonth.rate =
    out.dueInMonth.total > 0 ? Math.round((out.dueInMonth.paid / out.dueInMonth.total) * 1000) / 10 : null
  out.outstanding.amount = r2(out.outstanding.amount)
  out.overdue.amount = r2(out.overdue.amount)
  out.upcoming7d.amount = r2(out.upcoming7d.amount)
  out.byCourse = [...courses.values()]
    .map((c) => ({ ...c, collected: r2(c.collected), outstanding: r2(c.outstanding), overdue: r2(c.overdue) }))
    .sort((a, b) => b.outstanding - a.outstanding || b.collected - a.collected)
  return out
}
