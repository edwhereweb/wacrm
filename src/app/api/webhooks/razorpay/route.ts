// POST /api/webhooks/razorpay — Razorpay → WACRM.
// Subscribe to `payment_link.paid`. Auth: X-Razorpay-Signature, an HMAC
// of the raw body with RAZORPAY_WEBHOOK_SECRET. Settling is a
// compare-and-set, so Razorpay retries are harmless duplicates.

import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { markInstallmentPaid } from '@/lib/payments/mark-paid'
import { parsePaidEvent, verifyWebhookSignature } from '@/lib/payments/razorpay'
import { isUuid } from '@/lib/payments/api'

export async function POST(request: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET
  if (!secret) {
    return NextResponse.json({ error: 'Webhook not configured' }, { status: 503 })
  }
  const raw = await request.text()
  if (!verifyWebhookSignature(raw, request.headers.get('x-razorpay-signature'), secret)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const evt = parsePaidEvent(body)
  // Other events are acknowledged and ignored (a non-2xx makes
  // Razorpay retry for days).
  if (!evt || !isUuid(evt.installmentId)) {
    return NextResponse.json({ status: 'ignored' })
  }

  const db = supabaseAdmin()
  const { data: inst } = await db
    .from('payment_installments')
    .select('id, account_id, plan_id, amount, status, due_date')
    .eq('id', evt.installmentId)
    .maybeSingle()
  if (!inst) {
    console.warn('[razorpay-webhook] unknown installment', evt.installmentId)
    return NextResponse.json({ status: 'ignored' })
  }
  if (inst.status !== 'pending') {
    return NextResponse.json({ status: 'duplicate' })
  }

  // Never settle on a short payment: park it for a human instead.
  const expectedPaise = Math.round(Number(inst.amount) * 100)
  if (evt.amountPaidPaise != null && evt.amountPaidPaise < expectedPaise) {
    await db.from('payment_events').insert({
      account_id: inst.account_id,
      plan_id: inst.plan_id,
      installment_id: inst.id,
      kind: 'razorpay_amount_mismatch',
      due_date: inst.due_date,
      status: 'recorded',
      detail: { expectedPaise, paidPaise: evt.amountPaidPaise, paymentId: evt.paymentId },
    })
    return NextResponse.json({ status: 'amount_mismatch' })
  }

  const result = await markInstallmentPaid(db, {
    accountId: inst.account_id as string,
    installmentId: inst.id as string,
    actorId: null,
    paymentRef: evt.paymentId,
    source: 'razorpay',
    razorpayPaymentId: evt.paymentId,
  })
  return NextResponse.json({ status: result.ok ? 'paid' : 'duplicate' })
}
