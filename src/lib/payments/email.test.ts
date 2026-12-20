import { afterEach, describe, expect, it, vi } from 'vitest'
import { composePaymentEmail, isEmailConfigured } from './email'

const ctx = {
  name: 'Asha', course: 'Data Science', amount: '₹14,000', dueDate: '25 Dec 2026',
  startDate: '1 Jan 2027', payUrl: 'https://rzp.io/i/x', businessName: 'Edwhere Learning',
}

describe('composePaymentEmail', () => {
  it('reminders carry the amount, due date and pay link', () => {
    const m = composePaymentEmail('reminder_d2', ctx)
    expect(m.subject).toBe('Payment reminder: Data Science')
    expect(m.text).toContain('₹14,000 is due on 25 Dec 2026')
    expect(m.text).toContain('https://rzp.io/i/x')
    expect(m.html).toContain('<a href="https://rzp.io/i/x">')
  })
  it('words due-today and overdue correctly', () => {
    expect(composePaymentEmail('reminder_due', ctx).text).toContain('is due today (25 Dec 2026)')
    const o = composePaymentEmail('overdue', ctx)
    expect(o.subject).toBe('Payment overdue: Data Science')
    expect(o.text).toContain('was due on 25 Dec 2026')
  })
  it('asks to reply when there is no pay link', () => {
    expect(composePaymentEmail('reminder_d1', { ...ctx, payUrl: null }).text).toContain('reply to this email')
  })
  it('confirmation includes the invoice link when there is one', () => {
    const m = composePaymentEmail('paid_invoice', { ...ctx, invoiceUrl: 'https://crm.example.com/i.pdf' })
    expect(m.subject).toBe('Payment received: Data Science')
    expect(m.text).toContain('https://crm.example.com/i.pdf')
  })
  it('class-start email', () => {
    expect(composePaymentEmail('class_start', ctx).subject).toBe('Your Data Science class starts on 1 Jan 2027')
  })
  it('escapes HTML in names', () => {
    const m = composePaymentEmail('card_link', { ...ctx, name: '<script>x</script>' })
    expect(m.html).not.toContain('<script>')
    expect(m.html).toContain('&lt;script&gt;')
  })
})

describe('isEmailConfigured', () => {
  afterEach(() => vi.unstubAllEnvs())
  it('needs both SMTP_URL and a from address', () => {
    vi.stubEnv('SMTP_URL', 'smtp://u:p@h:587'); vi.stubEnv('PAYMENTS_EMAIL_FROM', '')
    expect(isEmailConfigured()).toBe(false)
    vi.stubEnv('PAYMENTS_EMAIL_FROM', 'Edwhere <b@e.com>')
    expect(isEmailConfigured()).toBe(true)
  })
})
