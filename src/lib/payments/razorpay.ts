// ============================================================
// Razorpay payment links (card / UPI / netbanking) for students who
// ask to pay by card. The static QR flow is untouched. Plain fetch —
// no SDK. Env: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET,
// RAZORPAY_WEBHOOK_SECRET (Dashboard → Webhooks → event
// `payment_link.paid`, URL /api/webhooks/razorpay).
// ============================================================

import crypto from 'crypto'

export function isRazorpayConfigured(): boolean {
  return !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
}

export interface CreateLinkInput {
  installmentId: string
  accountId: string
  amount: number
  currency: string
  description: string
  customerName: string | null
  customerPhone: string | null
}

export interface CreatedLink {
  id: string
  shortUrl: string
}

export async function createPaymentLink(
  input: CreateLinkInput,
  fetchImpl: typeof fetch = fetch
): Promise<CreatedLink> {
  const keyId = process.env.RAZORPAY_KEY_ID
  const keySecret = process.env.RAZORPAY_KEY_SECRET
  if (!keyId || !keySecret) throw new Error('Razorpay is not configured')

  const phone = input.customerPhone?.replace(/\D/g, '')
  const res = await fetchImpl('https://api.razorpay.com/v1/payment_links', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization:
        'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64'),
    },
    body: JSON.stringify({
      // Paise, integer. Partial payments off: a link settles one installment.
      amount: Math.round(input.amount * 100),
      currency: input.currency,
      accept_partial: false,
      reference_id: input.installmentId,
      description: input.description.slice(0, 250),
      customer: {
        ...(input.customerName && { name: input.customerName }),
        ...(phone && { contact: `+${phone}` }),
      },
      // We message the student on WhatsApp ourselves.
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: {
        installment_id: input.installmentId,
        account_id: input.accountId,
      },
    }),
  })
  const data = (await res.json().catch(() => ({}))) as {
    id?: string
    short_url?: string
    error?: { description?: string }
  }
  if (!res.ok || !data.id || !data.short_url) {
    throw new Error(
      `Razorpay: ${data.error?.description ?? `request failed (${res.status})`}`
    )
  }
  return { id: data.id, shortUrl: data.short_url }
}

/** Constant-time check of X-Razorpay-Signature over the RAW body. */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string | null,
  secret: string
): boolean {
  if (!signature) return false
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex')
  const a = Buffer.from(expected)
  const b = Buffer.from(signature.trim())
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export interface PaidEvent {
  installmentId: string
  paymentId: string | null
  /** Paise actually paid, when Razorpay reports it. */
  amountPaidPaise: number | null
  linkId: string | null
}

/** Extract a paid-link event; null for every other event type. */
export function parsePaidEvent(body: unknown): PaidEvent | null {
  const b = body as {
    event?: string
    payload?: {
      payment_link?: {
        entity?: {
          id?: string
          amount_paid?: number
          notes?: Record<string, unknown> | unknown[]
        }
      }
      payment?: { entity?: { id?: string; amount?: number } }
    }
  }
  if (b?.event !== 'payment_link.paid') return null
  const link = b.payload?.payment_link?.entity
  const notes = link?.notes
  const installmentId =
    notes && !Array.isArray(notes) ? notes.installment_id : undefined
  if (typeof installmentId !== 'string' || !installmentId) return null
  return {
    installmentId,
    paymentId: b.payload?.payment?.entity?.id ?? null,
    amountPaidPaise:
      typeof link?.amount_paid === 'number'
        ? link.amount_paid
        : (b.payload?.payment?.entity?.amount ?? null),
    linkId: link?.id ?? null,
  }
}
