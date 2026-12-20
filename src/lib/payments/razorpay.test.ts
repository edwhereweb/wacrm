import crypto from 'crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPaymentLink, parsePaidEvent, verifyWebhookSignature } from './razorpay'

describe('verifyWebhookSignature', () => {
  const body = '{"event":"payment_link.paid"}'
  const sig = crypto.createHmac('sha256', 's3cret').update(body).digest('hex')
  it('accepts a valid signature', () => {
    expect(verifyWebhookSignature(body, sig, 's3cret')).toBe(true)
  })
  it('rejects wrong, missing and tampered input', () => {
    expect(verifyWebhookSignature(body, sig, 'other')).toBe(false)
    expect(verifyWebhookSignature(body, null, 's3cret')).toBe(false)
    expect(verifyWebhookSignature(body + ' ', sig, 's3cret')).toBe(false)
    expect(verifyWebhookSignature(body, 'abc', 's3cret')).toBe(false)
  })
})

describe('parsePaidEvent', () => {
  const evt = {
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: 'plink_1', amount_paid: 1400000, notes: { installment_id: 'abc' } } },
      payment: { entity: { id: 'pay_9' } },
    },
  }
  it('extracts the installment, payment and amount', () => {
    expect(parsePaidEvent(evt)).toEqual({
      installmentId: 'abc', paymentId: 'pay_9', amountPaidPaise: 1400000, linkId: 'plink_1',
    })
  })
  it('ignores other events and links without our note', () => {
    expect(parsePaidEvent({ ...evt, event: 'payment_link.cancelled' })).toBeNull()
    expect(parsePaidEvent({ event: 'payment_link.paid', payload: { payment_link: { entity: { notes: [] } } } })).toBeNull()
    expect(parsePaidEvent(null)).toBeNull()
  })
})

describe('createPaymentLink', () => {
  afterEach(() => vi.unstubAllEnvs())
  it('posts paise amounts with basic auth and our installment note', async () => {
    vi.stubEnv('RAZORPAY_KEY_ID', 'rzp_id')
    vi.stubEnv('RAZORPAY_KEY_SECRET', 'rzp_secret')
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ id: 'plink_1', short_url: 'https://rzp.io/i/x' }),
    })
    const out = await createPaymentLink(
      { installmentId: 'inst-1', accountId: 'acc-1', amount: 14000.5, currency: 'INR',
        description: 'Course - installment 1', customerName: 'Asha', customerPhone: '91 98765 43210' },
      fetchMock as unknown as typeof fetch,
    )
    expect(out).toEqual({ id: 'plink_1', shortUrl: 'https://rzp.io/i/x' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.razorpay.com/v1/payment_links')
    expect(init.headers.Authorization).toBe('Basic ' + Buffer.from('rzp_id:rzp_secret').toString('base64'))
    const sent = JSON.parse(init.body)
    expect(sent.amount).toBe(1400050)
    expect(sent.accept_partial).toBe(false)
    expect(sent.notes.installment_id).toBe('inst-1')
    expect(sent.customer.contact).toBe('+919876543210')
  })
  it('surfaces Razorpay errors and refuses without credentials', async () => {
    vi.stubEnv('RAZORPAY_KEY_ID', 'a'); vi.stubEnv('RAZORPAY_KEY_SECRET', 'b')
    const bad = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: { description: 'nope' } }) })
    await expect(createPaymentLink({ installmentId: 'i', accountId: 'a', amount: 1, currency: 'INR', description: 'd', customerName: null, customerPhone: null }, bad as unknown as typeof fetch)).rejects.toThrow(/nope/)
    vi.stubEnv('RAZORPAY_KEY_ID', ''); 
    await expect(createPaymentLink({ installmentId: 'i', accountId: 'a', amount: 1, currency: 'INR', description: 'd', customerName: null, customerPhone: null })).rejects.toThrow(/not configured/)
  })
})
