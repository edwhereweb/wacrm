import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { bad, isUuid } from '@/lib/payments/api'

/** GET /api/payments/plans/:id/events — the plan's audit trail, newest first. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    if (!isUuid(id)) return bad('Invalid plan id', 404)
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('payment_events')
      .select('id, kind, status, attempts, error, detail, due_date, created_at, updated_at, actor_id')
      .eq('account_id', accountId)
      .eq('plan_id', id)
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) return bad(error.message, 500)
    return NextResponse.json({ events: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
