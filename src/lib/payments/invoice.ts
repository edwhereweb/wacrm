// ============================================================
// PDF invoice for a paid installment, generated on demand (nothing
// is stored). WhatsApp fetches it from a signed, unauthenticated
// URL: /api/payments/invoice/<installmentId>.pdf?t=<hmac>. The token
// only grants that one invoice, and only once it is paid.
// ============================================================

import crypto from 'crypto'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'

function tokenSecret(): string | null {
  return (
    process.env.PAYMENTS_INVOICE_SECRET?.trim() ||
    process.env.ENCRYPTION_KEY?.trim() ||
    null
  )
}

export function invoiceToken(installmentId: string): string | null {
  const secret = tokenSecret()
  if (!secret) return null
  return crypto
    .createHmac('sha256', secret)
    .update(`invoice:${installmentId}`)
    .digest('hex')
}

export function verifyInvoiceToken(
  installmentId: string,
  token: string | null
): boolean {
  const expected = invoiceToken(installmentId)
  if (!expected || !token) return false
  const a = Buffer.from(expected)
  const b = Buffer.from(token)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** Absolute invoice URL, or null when the site URL / secret is unset. */
export function invoiceUrl(installmentId: string): string | null {
  const base = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '')
  const token = invoiceToken(installmentId)
  if (!base || !token) return null
  return `${base}/api/payments/invoice/${installmentId}.pdf?t=${token}`
}

export interface InvoiceData {
  invoiceNumber: string
  paidAt: Date
  seller: { name: string; address: string | null; taxId: string | null }
  student: { name: string; phone: string | null }
  course: string
  planLabel: string
  installmentSeq: number
  installmentCount: number
  amount: number
  currency: string
  planTotal: number
  paidToDate: number
  paymentRef: string | null
  paidVia: 'manual' | 'razorpay' | null
}

/** Standard PDF fonts have no ₹ glyph, so amounts print as "Rs." */
function money(amount: number, currency: string): string {
  const n = amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${currency === 'INR' ? 'Rs.' : currency} ${n}`
}

/** Standard fonts are WinAnsi only; replace anything outside Latin-1. */
function safe(text: string): string {
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
}

export async function buildInvoicePdf(d: InvoiceData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([595, 842]) // A4
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const grey = rgb(0.4, 0.4, 0.4)
  const left = 50
  let y = 790

  const text = (
    s: string,
    x: number,
    yy: number,
    opts: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb> } = {}
  ) =>
    page.drawText(safe(s), {
      x,
      y: yy,
      size: opts.size ?? 11,
      font: opts.bold ? bold : font,
      color: opts.color ?? rgb(0, 0, 0),
    })

  text(d.seller.name, left, y, { size: 18, bold: true })
  y -= 16
  for (const line of (d.seller.address ?? '').split('\n').filter(Boolean)) {
    text(line, left, y, { size: 10, color: grey })
    y -= 13
  }
  if (d.seller.taxId) {
    text(`GSTIN / Tax ID: ${d.seller.taxId}`, left, y, { size: 10, color: grey })
    y -= 13
  }

  text('PAYMENT RECEIPT / INVOICE', 595 - 50 - 190, 790, { size: 12, bold: true })
  text(`No: ${d.invoiceNumber}`, 595 - 50 - 190, 772, { size: 10 })
  text(
    `Date: ${d.paidAt.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' })}`,
    595 - 50 - 190,
    759,
    { size: 10 }
  )

  y = Math.min(y, 730) - 30
  text('Billed to', left, y, { size: 10, color: grey })
  y -= 15
  text(d.student.name, left, y, { bold: true })
  if (d.student.phone) {
    y -= 14
    text(d.student.phone, left, y, { size: 10 })
  }

  y -= 40
  page.drawLine({ start: { x: left, y }, end: { x: 545, y }, thickness: 0.8, color: grey })
  y -= 18
  text('Description', left, y, { bold: true, size: 10 })
  text('Amount', 545 - 90, y, { bold: true, size: 10 })
  y -= 8
  page.drawLine({ start: { x: left, y }, end: { x: 545, y }, thickness: 0.8, color: grey })
  y -= 20
  text(d.course, left, y)
  text(money(d.amount, d.currency), 545 - 90, y)
  y -= 14
  text(
    `${d.planLabel} - installment ${d.installmentSeq} of ${d.installmentCount}`,
    left,
    y,
    { size: 10, color: grey }
  )
  y -= 24
  page.drawLine({ start: { x: left, y }, end: { x: 545, y }, thickness: 0.8, color: grey })
  y -= 20
  text('Total paid now', left, y, { bold: true })
  text(money(d.amount, d.currency), 545 - 90, y, { bold: true })

  y -= 40
  const balance = Math.max(d.planTotal - d.paidToDate, 0)
  const rows: [string, string][] = [
    ['Plan total', money(d.planTotal, d.currency)],
    ['Paid to date', money(d.paidToDate, d.currency)],
    ['Balance remaining', money(balance, d.currency)],
    [
      'Payment method',
      d.paidVia === 'razorpay' ? 'Razorpay (card / UPI / netbanking)' : 'UPI (QR)',
    ],
    ...(d.paymentRef ? ([['Reference', d.paymentRef]] as [string, string][]) : []),
  ]
  for (const [k, v] of rows) {
    text(k, left, y, { size: 10, color: grey })
    text(v, left + 150, y, { size: 10 })
    y -= 15
  }

  text('This is a computer-generated receipt and needs no signature.', left, 60, {
    size: 9,
    color: grey,
  })
  return pdf.save()
}
