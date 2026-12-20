import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildInvoicePdf, invoiceToken, invoiceUrl, verifyInvoiceToken } from './invoice'

afterEach(() => vi.unstubAllEnvs())

describe('invoice token', () => {
  it('is per-installment and verifiable', () => {
    vi.stubEnv('PAYMENTS_INVOICE_SECRET', 'k')
    const t = invoiceToken('a')!
    expect(verifyInvoiceToken('a', t)).toBe(true)
    expect(verifyInvoiceToken('b', t)).toBe(false)
    expect(verifyInvoiceToken('a', null)).toBe(false)
    expect(verifyInvoiceToken('a', t.slice(0, -1) + (t.endsWith('0') ? '1' : '0'))).toBe(false)
  })
  it('has no token or URL without a secret', () => {
    vi.stubEnv('PAYMENTS_INVOICE_SECRET', ''); vi.stubEnv('ENCRYPTION_KEY', '')
    expect(invoiceToken('a')).toBeNull()
    expect(invoiceUrl('a')).toBeNull()
  })
  it('builds a .pdf URL from the site URL', () => {
    vi.stubEnv('PAYMENTS_INVOICE_SECRET', 'k'); vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://crm.example.com/')
    expect(invoiceUrl('abc')).toMatch(/^https:\/\/crm\.example\.com\/api\/payments\/invoice\/abc\.pdf\?t=[0-9a-f]{64}$/)
  })
})

describe('buildInvoicePdf', () => {
  it('renders a PDF, tolerating non-Latin text', async () => {
    const bytes = await buildInvoicePdf({
      invoiceNumber: 'INV-2612-00001', paidAt: new Date('2026-12-20T05:00:00Z'),
      seller: { name: 'Edwhere Learning', address: 'Kochi\nKerala', taxId: null },
      student: { name: 'ആശ', phone: '+919876543210' },
      course: 'Data Science', planLabel: '3 months', installmentSeq: 1, installmentCount: 3,
      amount: 14000, currency: 'INR', planTotal: 42000, paidToDate: 14000,
      paymentRef: 'UTR123', paidVia: 'manual',
    })
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-')
    expect(bytes.length).toBeGreaterThan(1000)
  })
})
