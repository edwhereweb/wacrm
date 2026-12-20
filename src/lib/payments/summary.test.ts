import { describe, expect, it } from 'vitest'
import { csvCell, toCsv } from './csv'
import { isMonth, monthOf, monthRange, summarize, type SummaryRow } from './summary'

const row = (o: Partial<SummaryRow>): SummaryRow => ({
  course_id: 'c1', course_title: 'DS', amount: 1000, status: 'pending',
  due_date: '2027-01-10', paid_at: null, paid_via: null, ...o,
})
const opts = { month: '2027-01', today: '2027-01-12', timeZone: 'Asia/Kolkata' }

describe('month helpers', () => {
  it('monthOf uses the business timezone', () => {
    // 20:00 UTC on 31 Jan is already 1 Feb in India.
    expect(monthOf('2027-01-31T20:00:00Z', 'Asia/Kolkata')).toBe('2027-02')
  })
  it('range and validation', () => {
    expect(monthRange('2027-12')).toEqual({ from: '2027-12-01', to: '2028-01-01' })
    expect(isMonth('2027-01')).toBe(true)
    expect(isMonth('2027-13')).toBe(false)
    expect(isMonth('27-01')).toBe(false)
  })
})

describe('summarize', () => {
  const rows: SummaryRow[] = [
    row({ amount: 14000, status: 'paid', paid_at: '2027-01-05T05:00:00Z', paid_via: 'manual' }),
    row({ amount: 14000, status: 'paid', paid_at: '2027-01-06T05:00:00Z', paid_via: 'razorpay', course_id: 'c2', course_title: 'UX' }),
    row({ amount: 14000, status: 'paid', paid_at: '2026-12-30T05:00:00Z', paid_via: 'manual', due_date: '2026-12-30' }), // last month
    row({ amount: 5000, status: 'pending', due_date: '2027-01-08' }), // overdue
    row({ amount: 3000, status: 'pending', due_date: '2027-01-15' }), // upcoming
    row({ amount: 2000, status: 'pending', due_date: '2027-03-01' }), // later
    row({ amount: 9999, status: 'cancelled', due_date: '2027-01-09' }),
  ]
  const s = summarize(rows, opts)

  it('counts collections by paid month and method', () => {
    expect(s.collected).toEqual({ amount: 28000, count: 2, qr: 14000, razorpay: 14000 })
  })
  it('collection rate is paid / due among installments due this month', () => {
    // due in Jan: 14000 paid + 14000 paid + 5000 + 3000 pending (cancelled ignored)
    expect(s.dueInMonth).toEqual({ total: 36000, paid: 28000, rate: 77.8 })
  })
  it('outstanding, overdue and upcoming', () => {
    expect(s.outstanding).toEqual({ amount: 10000, count: 3 })
    expect(s.overdue).toEqual({ amount: 5000, count: 1 })
    expect(s.upcoming7d).toEqual({ amount: 3000, count: 1 })
  })
  it('groups by course, largest outstanding first', () => {
    expect(s.byCourse[0]).toMatchObject({ courseId: 'c1', collected: 14000, outstanding: 10000, overdue: 5000 })
    expect(s.byCourse[1]).toMatchObject({ courseId: 'c2', collected: 14000, outstanding: 0 })
  })
  it('has a null rate when nothing fell due', () => {
    expect(summarize([], opts).dueInMonth.rate).toBeNull()
  })
})

describe('csv', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('x\ny')).toBe('"x\ny"')
  })
  it('neutralises spreadsheet formulas but leaves negative numbers alone', () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`)
    expect(csvCell('+91 98765')).toBe("'+91 98765")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell(-5)).toBe('-5')
    expect(csvCell(null)).toBe('')
  })
  it('joins rows with CRLF', () => {
    expect(toCsv(['a', 'b'], [[1, 'x']])).toBe('a,b\r\n1,x\r\n')
  })
})
