// ============================================================
// PDF invoice for a paid installment, generated on demand (nothing
// is stored). WhatsApp fetches it from a signed, unauthenticated
// URL: /api/payments/invoice/<installmentId>.pdf?t=<hmac>. The token
// only grants that one invoice, and only once it is paid.
// ============================================================

import crypto from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import * as fontkit from 'fontkit'
import {
  PDFDocument,
  PDFHexString,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingColor,
  setFontAndSize,
  setTextMatrix,
  showText,
  type PDFFont,
  type PDFName,
  type PDFPage,
  type PDFRef,
} from 'pdf-lib'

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

export type GstSplit = 'igst' | 'cgst_sgst'

export interface InvoiceData {
  invoiceNumber: string
  paidAt: Date
  seller: { name: string; address: string | null; taxId: string | null }
  student: { name: string; phone: string | null }
  course: string
  planLabel: string
  installmentSeq: number
  installmentCount: number
  /** Amount received, GST-INCLUSIVE. */
  amount: number
  currency: string
  planTotal: number
  paidToDate: number
  paymentRef: string | null
  paidVia: 'manual' | 'razorpay' | null
  /** 0 = no tax lines (plain receipt). */
  gstRate?: number
  gstSplit?: GstSplit
}

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * Split a GST-inclusive amount into taxable value and tax. CGST and SGST
 * are each half of the tax; the odd paisa goes to CGST so the lines
 * always add back to `amount` exactly.
 */
export function gstBreakdown(
  amount: number,
  rate: number,
  split: GstSplit
): { taxable: number; lines: { label: string; amount: number }[] } {
  if (!(rate > 0)) return { taxable: r2(amount), lines: [] }
  const taxable = r2(amount / (1 + rate / 100))
  const tax = r2(amount - taxable)
  if (split === 'igst') {
    return { taxable, lines: [{ label: `IGST @ ${rate}%`, amount: tax }] }
  }
  const sgst = Math.floor((tax * 100) / 2) / 100
  const cgst = r2(tax - sgst)
  return {
    taxable,
    lines: [
      { label: `CGST @ ${r2(rate / 2)}%`, amount: cgst },
      { label: `SGST @ ${r2(rate / 2)}%`, amount: sgst },
    ],
  }
}

function money(amount: number, currency: string): string {
  const n = amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${currency === 'INR' ? '₹' : `${currency} `}${n}`
}

// ---- fonts -------------------------------------------------
// Noto Sans (Latin) + Noto Sans Malayalam; the Malayalam files also
// carry ₹. Text is split into runs so each run uses the font that has
// its glyphs, and Malayalam runs stay contiguous for correct shaping.

const FONT_DIR = path.join(process.cwd(), 'src', 'lib', 'payments', 'fonts')
type FontBytes = Record<'latin' | 'latinBold' | 'ml' | 'mlBold', Uint8Array>
let fontBytes: Promise<FontBytes> | null = null

function loadFontBytes(): Promise<FontBytes> {
  fontBytes ??= Promise.all(
    ['latin-regular', 'latin-bold', 'malayalam-regular', 'malayalam-bold'].map(
      (f) => fs.readFile(path.join(FONT_DIR, `${f}.ttf`))
    )
  ).then(([latin, latinBold, ml, mlBold]) => ({ latin, latinBold, ml, mlBold }))
  fontBytes.catch(() => (fontBytes = null)) // don't cache a failed read
  return fontBytes
}

type Script = 'latin' | 'ml'

const isMalayalam = (cp: number) =>
  (cp >= 0x0d00 && cp <= 0x0d7f) || cp === 0x200c || cp === 0x200d || cp === 0x20b9

/** Split into runs by font. Spaces always use the Latin font (its space has a sane width). */
export function splitRuns(text: string): { text: string; script: Script }[] {
  const runs: { text: string; script: Script }[] = []
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    const script: Script = isMalayalam(cp) ? 'ml' : 'latin'
    const last = runs[runs.length - 1]
    if (last && last.script === script) last.text += ch
    else runs.push({ text: ch, script })
  }
  return runs
}

interface ShapedGlyph {
  gid: number
  xAdvance: number
  xOffset: number
  yOffset: number
}

interface Fonts {
  regular: Record<Script, PDFFont>
  bold: Record<Script, PDFFont>
  has: Record<Script, (cp: number) => boolean>
  /** HarfBuzz shaping for Malayalam (null → fall back to pdf-lib/fontkit). */
  shape: ((text: string, bold: boolean) => ShapedGlyph[]) | null
  upem: number
}

/**
 * fontkit's Indic shaper garbles common Malayalam conjuncts (ശ്രീ, ലക്ഷ്മി,
 * ത്ര...), which would misspell a student's name on an invoice. HarfBuzz
 * shapes them correctly, so Malayalam runs are shaped with it and drawn as
 * raw glyph ids. The fonts are embedded whole (not subset), so a PDF code
 * IS the font's glyph id.
 */
async function loadHarfbuzz(b: FontBytes): Promise<Pick<Fonts, 'shape' | 'upem'>> {
  try {
    const hb = await import('harfbuzzjs')
    const make = (bytes: Uint8Array) => {
      const face = new hb.Face(new hb.Blob(bytes))
      return { face, font: new hb.Font(face) }
    }
    const regular = make(b.ml)
    const bold = make(b.mlBold)
    return {
      upem: regular.face.upem,
      shape: (text, isBold) => {
        // hb.Buffer is freed by harfbuzzjs's FinalizationRegistry.
        const buffer = new hb.Buffer()
        buffer.addText(text)
        buffer.guessSegmentProperties()
        hb.shape((isBold ? bold : regular).font, buffer)
        const infos = buffer.getGlyphInfos()
        const pos = buffer.getGlyphPositions()
        return infos.map((g, i) => ({
          gid: g.codepoint,
          xAdvance: pos[i].xAdvance,
          xOffset: pos[i].xOffset,
          yOffset: pos[i].yOffset,
        }))
      },
    }
  } catch (err) {
    console.error('[invoice] harfbuzz unavailable, using basic shaping:', err)
    return { shape: null, upem: 1000 }
  }
}

async function embedFonts(pdf: PDFDocument): Promise<Fonts> {
  pdf.registerFontkit(fontkit as never)
  const b = await loadFontBytes()
  const [latin, latinBold, ml, mlBold] = await Promise.all([
    pdf.embedFont(b.latin),
    pdf.embedFont(b.latinBold),
    pdf.embedFont(b.ml),
    pdf.embedFont(b.mlBold),
  ])
  const latinKit = (fontkit as unknown as { create(b: Uint8Array): { hasGlyphForCodePoint(c: number): boolean } }).create(b.latin)
  const mlKit = (fontkit as unknown as { create(b: Uint8Array): { hasGlyphForCodePoint(c: number): boolean } }).create(b.ml)
  return {
    regular: { latin, ml },
    bold: { latin: latinBold, ml: mlBold },
    has: {
      latin: (cp) => latinKit.hasGlyphForCodePoint(cp),
      ml: (cp) => mlKit.hasGlyphForCodePoint(cp),
    },
    ...(await loadHarfbuzz(b)),
  }
}

/** Replace characters neither font can draw (e.g. other scripts) with "?". */
function drawable(text: string, fonts: Fonts): string {
  let out = ''
  for (const ch of text.normalize('NFC')) {
    const cp = ch.codePointAt(0)!
    if (cp < 0x20) continue
    out += fonts.has[isMalayalam(cp) ? 'ml' : 'latin'](cp) ? ch : '?'
  }
  return out
}

const hex4 = (n: number) => n.toString(16).padStart(4, '0')

class Writer {
  constructor(
    private page: PDFPage,
    private fonts: Fonts
  ) {}

  private runWidth(run: { text: string; script: Script }, size: number, bold: boolean): number {
    if (run.script === 'ml' && this.fonts.shape) {
      const glyphs = this.fonts.shape(run.text, bold)
      return glyphs.reduce((w, g) => w + g.xAdvance, 0) * (size / this.fonts.upem)
    }
    return (bold ? this.fonts.bold : this.fonts.regular)[run.script].widthOfTextAtSize(run.text, size)
  }

  width(text: string, size: number, bold = false): number {
    return splitRuns(drawable(text, this.fonts)).reduce((w, r) => w + this.runWidth(r, size, bold), 0)
  }

  private drawShaped(run: string, x: number, y: number, size: number, bold: boolean, color: ReturnType<typeof rgb>) {
    const font = (bold ? this.fonts.bold : this.fonts.regular).ml
    const key = (
      this.page as unknown as { node: { newFontDictionary(name: string, ref: PDFRef): PDFName } }
    ).node.newFontDictionary(font.name, font.ref)
    const scale = size / this.fonts.upem
    const ops = [pushGraphicsState(), setFillingColor(color), beginText(), setFontAndSize(key, size)]
    let cx = x
    for (const g of this.fonts.shape!(run, bold)) {
      ops.push(
        setTextMatrix(1, 0, 0, 1, cx + g.xOffset * scale, y + g.yOffset * scale),
        showText(PDFHexString.of(hex4(g.gid)))
      )
      cx += g.xAdvance * scale
    }
    ops.push(endText(), popGraphicsState())
    this.page.pushOperators(...ops)
  }

  draw(
    text: string,
    x: number,
    y: number,
    o: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; align?: 'left' | 'right' } = {}
  ) {
    const size = o.size ?? 10.5
    const bold = !!o.bold
    const color = o.color ?? rgb(0, 0, 0)
    let cx = o.align === 'right' ? x - this.width(text, size, bold) : x
    for (const run of splitRuns(drawable(text, this.fonts))) {
      if (run.script === 'ml' && this.fonts.shape) {
        this.drawShaped(run.text, cx, y, size, bold, color)
      } else {
        const font = (bold ? this.fonts.bold : this.fonts.regular)[run.script]
        this.page.drawText(run.text, { x: cx, y, size, font, color })
      }
      cx += this.runWidth(run, size, bold)
    }
  }
}

export async function buildInvoicePdf(d: InvoiceData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([595, 842]) // A4
  const w = new Writer(page, await embedFonts(pdf))
  const grey = rgb(0.4, 0.4, 0.4)
  const L = 50
  const R = 545
  const rate = d.gstRate ?? 0
  const isTaxInvoice = rate > 0 && !!d.seller.taxId

  let y = 790
  w.draw(d.seller.name, L, y, { size: 16, bold: true })
  y -= 17
  for (const line of (d.seller.address ?? '').split('\n').filter(Boolean)) {
    w.draw(line, L, y, { size: 9.5, color: grey })
    y -= 12.5
  }
  if (d.seller.taxId) {
    w.draw(`GSTIN: ${d.seller.taxId}`, L, y, { size: 9.5, color: grey })
    y -= 12.5
  }

  w.draw(isTaxInvoice ? 'TAX INVOICE' : 'PAYMENT RECEIPT', R, 790, { size: 13, bold: true, align: 'right' })
  w.draw(`No: ${d.invoiceNumber}`, R, 772, { size: 10, align: 'right' })
  w.draw(
    `Date: ${d.paidAt.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' })}`,
    R,
    759,
    { size: 10, align: 'right' }
  )

  y = Math.min(y, 735) - 28
  w.draw('Billed to', L, y, { size: 9.5, color: grey })
  y -= 15
  w.draw(d.student.name, L, y, { bold: true })
  if (d.student.phone) {
    y -= 13.5
    w.draw(d.student.phone, L, y, { size: 10 })
  }

  const rule = (yy: number) =>
    page.drawLine({ start: { x: L, y: yy }, end: { x: R, y: yy }, thickness: 0.8, color: grey })

  y -= 36
  rule(y)
  y -= 16
  w.draw('Description', L, y, { bold: true, size: 9.5 })
  if (isTaxInvoice) w.draw('SAC', 330, y, { bold: true, size: 9.5 })
  w.draw('Amount', R, y, { bold: true, size: 9.5, align: 'right' })
  y -= 8
  rule(y)
  y -= 20
  const { taxable, lines } = gstBreakdown(d.amount, rate, d.gstSplit ?? 'igst')
  w.draw(d.course, L, y)
  if (isTaxInvoice) w.draw('999293', 330, y, { size: 10 })
  w.draw(money(isTaxInvoice ? taxable : d.amount, d.currency), R, y, { align: 'right' })
  y -= 14
  w.draw(`${d.planLabel} - installment ${d.installmentSeq} of ${d.installmentCount}`, L, y, {
    size: 9.5,
    color: grey,
  })
  y -= 24
  rule(y)

  if (isTaxInvoice) {
    for (const line of lines) {
      y -= 18
      w.draw(line.label, 330, y, { size: 10 })
      w.draw(money(line.amount, d.currency), R, y, { align: 'right', size: 10 })
    }
  }
  y -= 22
  w.draw('Total paid', isTaxInvoice ? 330 : L, y, { bold: true })
  w.draw(money(d.amount, d.currency), R, y, { bold: true, align: 'right' })
  if (isTaxInvoice) {
    y -= 13
    w.draw('Amount is inclusive of GST.', 330, y, { size: 8.5, color: grey })
  }

  y -= 38
  const balance = Math.max(d.planTotal - d.paidToDate, 0)
  const rows: [string, string][] = [
    ['Plan total', money(d.planTotal, d.currency)],
    ['Paid to date', money(d.paidToDate, d.currency)],
    ['Balance remaining', money(balance, d.currency)],
    ['Payment method', d.paidVia === 'razorpay' ? 'Razorpay (card / UPI / netbanking)' : 'UPI (QR)'],
    ...(d.paymentRef ? ([['Reference', d.paymentRef]] as [string, string][]) : []),
  ]
  for (const [k, v] of rows) {
    w.draw(k, L, y, { size: 10, color: grey })
    w.draw(v, L + 150, y, { size: 10 })
    y -= 15
  }

  w.draw('This is a computer-generated document and needs no signature.', L, 60, {
    size: 8.5,
    color: grey,
  })
  return pdf.save()
}
