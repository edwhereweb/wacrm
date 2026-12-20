// ============================================================
// Email channel for students outside the WhatsApp regions.
// SMTP via nodemailer. Env: SMTP_URL (e.g. smtps://user:pass@host:465)
// and PAYMENTS_EMAIL_FROM (e.g. "Edwhere <billing@edwhere.com>").
// ============================================================

import type { PaymentTemplateKey } from '@/lib/payments/notify'

export function isEmailConfigured(): boolean {
  return !!(process.env.SMTP_URL?.trim() && process.env.PAYMENTS_EMAIL_FROM?.trim())
}

export interface EmailContext {
  /** Student's name, course and the pre-formatted amount (e.g. "₹14,000"). */
  name: string
  course: string
  amount: string
  /** Pre-formatted dates (e.g. "25 Dec 2026"). */
  dueDate?: string
  startDate?: string
  /** Razorpay link, when one could be made. */
  payUrl?: string | null
  invoiceUrl?: string | null
  businessName: string
}

export interface ComposedEmail {
  subject: string
  text: string
  html: string
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Pure: the email equivalent of each WhatsApp template. */
export function composePaymentEmail(
  template: PaymentTemplateKey,
  c: EmailContext
): ComposedEmail {
  const pay = c.payUrl
    ? `You can pay securely online here: ${c.payUrl}`
    : 'Please reply to this email and we will help you complete the payment.'
  let subject: string
  let lines: string[]
  switch (template) {
    case 'reminder_d2':
    case 'reminder_d1':
    case 'reminder_due':
    case 'overdue': {
      subject =
        template === 'overdue'
          ? `Payment overdue: ${c.course}`
          : `Payment reminder: ${c.course}`
      const when =
        template === 'overdue'
          ? `was due on ${c.dueDate}`
          : template === 'reminder_due'
            ? `is due today (${c.dueDate})`
            : `is due on ${c.dueDate}`
      lines = [`Hi ${c.name},`, `Your ${c.course} installment of ${c.amount} ${when}.`, pay]
      break
    }
    case 'card_link':
      subject = `Pay your ${c.course} installment`
      lines = [`Hi ${c.name},`, `Your ${c.course} installment is ${c.amount}.`, pay]
      break
    case 'paid_confirmation':
    case 'paid_invoice':
      subject = `Payment received: ${c.course}`
      lines = [
        `Hi ${c.name},`,
        `We received your payment of ${c.amount} for ${c.course}. Thank you!`,
        ...(c.invoiceUrl ? [`Your invoice: ${c.invoiceUrl}`] : []),
      ]
      break
    case 'class_start':
      subject = `Your ${c.course} class starts on ${c.startDate}`
      lines = [`Hi ${c.name},`, `Your ${c.course} class starts on ${c.startDate}. See you there!`]
      break
  }
  lines.push(`— ${c.businessName}`)
  const html = lines
    .map((l) => `<p>${esc(l).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`)
    .join('')
  return { subject, text: lines.join('\n\n'), html }
}

export async function sendPaymentEmail(to: string, mail: ComposedEmail): Promise<void> {
  const url = process.env.SMTP_URL?.trim()
  const from = process.env.PAYMENTS_EMAIL_FROM?.trim()
  if (!url || !from) throw new Error('Email is not configured (SMTP_URL, PAYMENTS_EMAIL_FROM)')
  const { default: nodemailer } = await import('nodemailer')
  await nodemailer
    .createTransport(url)
    .sendMail({ from, to, subject: mail.subject, text: mail.text, html: mail.html })
}
