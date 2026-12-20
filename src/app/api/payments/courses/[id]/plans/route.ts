import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { bad, intInRange, isUuid, positiveMoney, readJson } from '@/lib/payments/api'

/** POST /api/payments/courses/:id/plans (admin+) — add a plan option. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    if (!isUuid(id)) return bad('Invalid course id', 404)
    const { supabase, accountId } = await requireRole('admin')
    const body = await readJson(request)
    const label = typeof body?.label === 'string' ? body.label.trim() : ''
    const count = intInRange(body?.installment_count, 1, 24)
    const total = positiveMoney(body?.total_amount)
    const interval = body?.interval_months == null ? 1 : intInRange(body.interval_months, 1, 12)
    if (!label || count === null || total === null || interval === null) {
      return bad('label, installment_count (1–24) and a positive total_amount are required')
    }
    const { data: course } = await supabase
      .from('payment_courses')
      .select('id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!course) return bad('Course not found', 404)

    const { data, error } = await supabase
      .from('payment_plan_options')
      .insert({
        account_id: accountId,
        course_id: id,
        label,
        installment_count: count,
        total_amount: total,
        interval_months: interval,
      })
      .select('id')
      .single()
    if (error) return bad(error.message, 500)
    return NextResponse.json({ id: data.id }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
