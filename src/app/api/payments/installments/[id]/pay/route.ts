import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { bad, isUuid, readJson } from '@/lib/payments/api'
import { markInstallmentPaid } from '@/lib/payments/mark-paid'

/**
 * POST /api/payments/installments/:id/pay (agent+)
 * Static-QR payments can't be auto-detected, so a marketer marks the
 * installment paid (with the UPI/transaction ref). Records the audit
 * event, issues the invoice number, completes the plan when nothing is
 * left, and sends the confirmation + invoice PDF (best-effort — a
 * failed message never rolls back the payment).
 * { payment_ref?: string }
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
    const ref =
      typeof body?.payment_ref === 'string' && body.payment_ref.trim()
        ? body.payment_ref.trim().slice(0, 200)
        : null

    // RLS-scoped existence check before the service-role settle.
    const { data: visible } = await supabase
      .from('payment_installments')
      .select('id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!visible) return bad('Pending installment not found', 404)

    const result = await markInstallmentPaid(supabaseAdmin(), {
      accountId,
      installmentId: id,
      actorId: userId,
      paymentRef: ref,
      source: 'manual',
    })
    if (!result.ok) return bad('Pending installment not found', 404)
    return NextResponse.json({
      ok: true,
      plan_completed: result.planCompleted,
      invoice_number: result.invoiceNumber,
      confirmation: result.confirmation,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
