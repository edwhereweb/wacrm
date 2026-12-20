import type { SupabaseClient } from '@supabase/supabase-js'

import { createPaymentLink, isRazorpayConfigured } from '@/lib/payments/razorpay'

export interface CardLinkInput {
  installmentId: string
  accountId: string
  seq: number
  amount: number
  currency: string
  courseTitle: string
  customerName: string | null
  customerPhone: string | null
  /** The installment's stored link, if it already has one. */
  existingUrl?: string | null
}

/**
 * One Razorpay payment link per installment: reuse the stored one, else
 * create and store it. Returns null when Razorpay isn't configured.
 * `db` must be allowed to update payment_installments (service role).
 */
export async function ensureCardLink(
  db: SupabaseClient,
  i: CardLinkInput
): Promise<string | null> {
  if (i.existingUrl) return i.existingUrl
  if (!isRazorpayConfigured()) return null
  const link = await createPaymentLink({
    installmentId: i.installmentId,
    accountId: i.accountId,
    amount: i.amount,
    currency: i.currency,
    description: `${i.courseTitle} - installment ${i.seq}`,
    customerName: i.customerName,
    customerPhone: i.customerPhone,
  })
  // Only the first writer wins; a concurrent link just goes unused.
  await db
    .from('payment_installments')
    .update({ razorpay_link_id: link.id, razorpay_link_url: link.shortUrl })
    .eq('id', i.installmentId)
    .is('razorpay_link_id', null)
  return link.shortUrl
}
