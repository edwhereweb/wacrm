import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { bad, intInRange, positiveMoney, readJson } from '@/lib/payments/api'

/** GET /api/payments/courses — courses with their plan options. */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('payment_courses')
      .select(
        'id, title, lms_course_id, list_price, currency, is_active, plans:payment_plan_options(id, label, installment_count, total_amount, interval_months, is_active)',
      )
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
    if (error) return bad(error.message, 500)
    return NextResponse.json({ courses: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/payments/courses (admin+)
 * { title, list_price, lms_course_id?, currency?,
 *   plans?: [{ label, installment_count, total_amount, interval_months? }] }
 *
 * `total_amount` is a FIXED amount per plan (e.g. full pay 40000,
 * 3 months 42000) — not a percentage.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const body = await readJson(request)
    if (!body) return bad('Invalid request body')

    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const price = positiveMoney(body.list_price)
    if (!title) return bad('title is required')
    if (price === null) return bad('list_price must be a positive number')

    const rawPlans = Array.isArray(body.plans) ? body.plans : []
    const plans: {
      label: string
      installment_count: number
      total_amount: number
      interval_months: number
    }[] = []
    for (const p of rawPlans) {
      const o = (p ?? {}) as Record<string, unknown>
      const label = typeof o.label === 'string' ? o.label.trim() : ''
      const count = intInRange(o.installment_count, 1, 24)
      const total = positiveMoney(o.total_amount)
      const interval = o.interval_months == null ? 1 : intInRange(o.interval_months, 1, 12)
      if (!label || count === null || total === null || interval === null) {
        return bad('Each plan needs label, installment_count (1–24) and a positive total_amount')
      }
      plans.push({ label, installment_count: count, total_amount: total, interval_months: interval })
    }

    const { data: course, error } = await supabase
      .from('payment_courses')
      .insert({
        account_id: accountId,
        title,
        list_price: price,
        currency:
          typeof body.currency === 'string' && body.currency.trim()
            ? body.currency.trim().toUpperCase().slice(0, 3)
            : 'INR',
        lms_course_id:
          typeof body.lms_course_id === 'string' && body.lms_course_id.trim()
            ? body.lms_course_id.trim()
            : null,
      })
      .select('id')
      .single()
    if (error || !course) return bad(error?.message ?? 'Failed to create course', 500)

    if (plans.length) {
      const { error: planErr } = await supabase
        .from('payment_plan_options')
        .insert(plans.map((p) => ({ ...p, account_id: accountId, course_id: course.id })))
      if (planErr) {
        await supabase.from('payment_courses').delete().eq('id', course.id)
        return bad(planErr.message, 500)
      }
    }
    return NextResponse.json({ id: course.id }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
