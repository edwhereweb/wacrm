import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { runReminderCycle } from '@/lib/payments/reminders'

/**
 * Payment reminder cron. Hit every few minutes (see
 * .github/workflows/cron.yml) with the shared `x-cron-secret`
 * (AUTOMATION_CRON_SECRET). Idempotent: each reminder is claimed in
 * `payment_events`, so overlapping or repeated runs never double-send.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const want = Buffer.from(expected)
  if (supplied.length !== want.length || !timingSafeEqual(supplied, want)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const summary = await runReminderCycle(supabaseAdmin())
    return NextResponse.json(summary)
  } catch (err) {
    console.error('[payments/cron]', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'cycle failed' },
      { status: 500 },
    )
  }
}
