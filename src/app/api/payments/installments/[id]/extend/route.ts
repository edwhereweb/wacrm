import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { bad, isIsoDate, isUuid, readJson } from '@/lib/payments/api'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { restorePlanAccessIfCurrent } from '@/lib/payments/lms-access'
import { validateExtension } from '@/lib/payments/schedule'

/**
 * POST /api/payments/installments/:id/extend (agent+ — marketers may
 * approve extensions themselves; every one is audited).
 * { new_due_date: 'YYYY-MM-DD', reason: string }
 * One extension per installment, max 30 days.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params
    if (!isUuid(id)) return bad('Invalid installment id', 404)
    const { supabase, accountId, userId } = await requireRole('agent')
    const body = await readJson(request)
    if (!isIsoDate(body?.new_due_date)) return bad('new_due_date must be YYYY-MM-DD')
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    if (reason.length < 3) return bad('A reason is required')

    const { data: inst } = await supabase
      .from('payment_installments')
      .select('id, plan_id, due_date, status, extension_count')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!inst || inst.status !== 'pending') return bad('Pending installment not found', 404)

    const problem = validateExtension({
      currentDue: inst.due_date,
      newDue: body.new_due_date as string,
      extensionCount: inst.extension_count,
    })
    if (problem) return bad(problem)

    // Compare-and-set so two simultaneous extends can't both win.
    const { data: updated } = await supabase
      .from('payment_installments')
      .update({ due_date: body.new_due_date, extension_count: inst.extension_count + 1 })
      .eq('id', id)
      .eq('status', 'pending')
      .eq('extension_count', inst.extension_count)
      .select('id')
      .maybeSingle()
    if (!updated) return bad('Installment changed — reload and retry', 409)

    await supabase.from('payment_events').insert({
      account_id: accountId,
      plan_id: inst.plan_id,
      installment_id: id,
      kind: 'extended',
      due_date: body.new_due_date,
      status: 'recorded',
      actor_id: userId,
      detail: { from: inst.due_date, to: body.new_due_date, reason },
    })
    // An extension that makes the plan current again restores access.
    await restorePlanAccessIfCurrent(supabaseAdmin(), inst.plan_id, userId)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
