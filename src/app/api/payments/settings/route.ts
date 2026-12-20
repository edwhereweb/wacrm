import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { bad, intInRange, readJson } from '@/lib/payments/api'
import {
  DEFAULT_GRACE_DAYS,
  MAX_GRACE_DAYS,
} from '@/lib/payments/schedule'

/** GET /api/payments/settings — account default grace days. */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data } = await supabase
      .from('payment_settings')
      .select('grace_days')
      .eq('account_id', accountId)
      .maybeSingle()
    return NextResponse.json({
      grace_days: data?.grace_days ?? DEFAULT_GRACE_DAYS,
      max_grace_days: MAX_GRACE_DAYS,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/payments/settings (admin+) — { grace_days: 0..3 }. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const body = await readJson(request)
    const grace = intInRange(body?.grace_days, 0, MAX_GRACE_DAYS)
    if (grace === null) return bad(`grace_days must be 0–${MAX_GRACE_DAYS}`)
    const { error } = await supabase
      .from('payment_settings')
      .upsert({ account_id: accountId, grace_days: grace })
    if (error) return bad(error.message, 500)
    return NextResponse.json({ grace_days: grace })
  } catch (err) {
    return toErrorResponse(err)
  }
}
