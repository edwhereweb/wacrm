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
  it('renders conjunct-heavy Malayalam and a GST invoice without throwing', async () => {
    const bytes = await buildInvoicePdf({
      invoiceNumber: 'INV-2612-00002', paidAt: new Date('2026-12-20T05:00:00Z'),
      seller: { name: 'Edwhere Learning', address: null, taxId: '32ABCDE1234F1Z5' },
      student: { name: 'ശ്രീജിത്ത് ലക്ഷ്മി', phone: null },
      course: 'ക്ഷേത്രം സ്വപ്ന', planLabel: 'Full', installmentSeq: 1, installmentCount: 1,
      amount: 40000, currency: 'INR', planTotal: 40000, paidToDate: 40000,
      paymentRef: null, paidVia: 'razorpay', gstRate: 18, gstSplit: 'igst',
    })
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-')
  })
})

import { gstBreakdown, splitRuns } from './invoice'

describe('gstBreakdown', () => {
  it('splits an inclusive amount and the lines add back exactly', () => {
    const b = gstBreakdown(14000, 18, 'cgst_sgst')
    expect(b.taxable).toBe(11864.41)
    expect(b.lines.map((l) => l.label)).toEqual(['CGST @ 9%', 'SGST @ 9%'])
    expect(Math.round((b.taxable + b.lines.reduce((a, l) => a + l.amount, 0)) * 100)).toBe(1400000)
  })
  it('IGST is a single line; rate 0 has no tax lines', () => {
    expect(gstBreakdown(1180, 18, 'igst')).toEqual({ taxable: 1000, lines: [{ label: 'IGST @ 18%', amount: 180 }] })
    expect(gstBreakdown(500, 0, 'igst')).toEqual({ taxable: 500, lines: [] })
  })
  it('gives the odd paisa to CGST so the total always matches', () => {
    const b = gstBreakdown(100.01, 5, 'cgst_sgst')
    const total = b.taxable + b.lines.reduce((a, l) => a + l.amount, 0)
    expect(Math.round(total * 100)).toBe(10001)
  })
})

describe('splitRuns', () => {
  it('routes Malayalam and ₹ to the Malayalam font and the rest to Latin', () => {
    expect(splitRuns('ശ്രീ Data ₹5')).toEqual([
      { text: 'ശ്രീ', script: 'ml' },
      { text: ' Data ', script: 'latin' },
      { text: '₹', script: 'ml' },
      { text: '5', script: 'latin' },
    ])
  })
})
