import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { bad, isUuid } from '@/lib/payments/api'

/**
 * POST /api/payments/plans/:id/cancel (agent+)
 * Stops all reminders. Paid installments stay as the record.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    if (!isUuid(id)) return bad('Invalid plan id', 404)
    const { supabase, accountId, userId } = await requireRole('agent')

    const { data: plan } = await supabase
      .from('student_payment_plans')
      .update({ status: 'cancelled' })
      .eq('id', id)
      .eq('account_id', accountId)
      .eq('status', 'active')
      .select('id')
      .maybeSingle()
    if (!plan) return bad('Active plan not found', 404)

    await supabase
      .from('payment_installments')
      .update({ status: 'cancelled' })
      .eq('plan_id', id)
      .eq('status', 'pending')
    await supabase.from('payment_events').insert({
      account_id: accountId,
      plan_id: id,
      kind: 'plan_cancelled',
      status: 'recorded',
      actor_id: userId,
    })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
