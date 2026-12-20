import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { bad, isUuid } from '@/lib/payments/api'
import { MAX_ATTEMPTS } from '@/lib/payments/reminders'

/**
 * POST /api/payments/plans/:id/retry (agent+)
 * A reminder that failed MAX_ATTEMPTS times is not retried again on its
 * own. After fixing the cause (template approved, email added, LMS key…)
 * this gives those events a fresh set of attempts; the next cron run
 * (≤5 min) picks them up if their reminder is still due today.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    if (!isUuid(id)) return bad('Invalid plan id', 404)
    const { supabase, accountId, userId } = await requireRole('agent')

    const { data, error } = await supabase
      .from('payment_events')
      .update({ attempts: 1, error: null })
      .eq('account_id', accountId)
      .eq('plan_id', id)
      .eq('status', 'failed')
      .gte('attempts', MAX_ATTEMPTS)
      .select('id')
    if (error) return bad(error.message, 500)

    await supabase.from('payment_events').insert({
      account_id: accountId,
      plan_id: id,
      kind: 'retry_requested',
      status: 'recorded',
      actor_id: userId,
      detail: { reset: data?.length ?? 0 },
    })
    return NextResponse.json({ reset: data?.length ?? 0 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
