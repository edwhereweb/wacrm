import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { runReminderCycle } from './reminders'

/** Chainable fake: every query method returns itself; awaiting yields the table's rows. */
function fakeDb(tables: Record<string, { data?: unknown[]; count?: number }>) {
  const writes: string[] = []
  const from = (table: string) => {
    const t = tables[table] ?? {}
    const chain: Record<string, unknown> = {}
    const proxy: unknown = new Proxy(chain, {
      get(_, prop: string) {
        if (prop === 'then') {
          return (resolve: (v: unknown) => void) =>
            resolve({ data: t.data ?? [], count: t.count ?? 0, error: null })
        }
        if (['insert', 'update', 'upsert', 'delete', 'rpc'].includes(prop)) {
          return () => { writes.push(`${table}.${prop}`); return proxy }
        }
        return () => proxy
      },
    })
    return proxy
  }
  return { db: { from, rpc: () => { writes.push('rpc'); return Promise.resolve({}) } } as unknown as SupabaseClient, writes }
}

const plan = (phone: string, over: Record<string, unknown> = {}) => ({
  id: 'plan-1', account_id: 'acc', status: 'active', grace_days: 2, class_start_date: '2027-03-01',
  access_suspended_at: null,
  contact: { id: 'c', name: 'Asha', phone, email: null },
  course: { title: 'DS', currency: 'INR' },
  ...over,
})
const inst = (due: string, p: ReturnType<typeof plan>) => ({
  id: 'inst-1', account_id: 'acc', plan_id: 'plan-1', seq: 1, amount: 14000, due_date: due,
  razorpay_link_url: null, plan: p,
})

// 2027-01-10 11:30 IST
const now = new Date('2027-01-10T06:00:00Z')

describe('runReminderCycle dry run', () => {
  it('plans reminders by channel without writing anything', async () => {
    const { db, writes } = fakeDb({
      payment_settings: { data: [{ account_id: 'acc', grace_days: 2, whatsapp_dial_codes: ['91'], business_name: null }] },
      payment_installments: { data: [inst('2027-01-12', plan('+919876543210')), { ...inst('2027-01-11', plan('+971501234567')), id: 'inst-2' }] },
      student_payment_plans: { data: [] },
      payment_events: { count: 0 },
    })
    const out = await runReminderCycle(db, now, { dryRun: true })
    expect(out.planned).toEqual([
      expect.objectContaining({ type: 'reminder', kind: 'reminder_d2', channel: 'whatsapp', phone: '********3210', alreadyHandled: false }),
      expect.objectContaining({ type: 'reminder', kind: 'reminder_d1', channel: 'email', phone: '********4567' }),
    ])
    expect(writes).toEqual([]) // no claims, sends, suspends or restores
  })

  it('plans a suspension once past grace, and marks already-claimed work', async () => {
    const { db, writes } = fakeDb({
      payment_settings: { data: [] },
      payment_installments: { data: [inst('2027-01-06', plan('+919876543210'))] }, // 4 days late > grace 2
      student_payment_plans: { data: [] },
      payment_events: { count: 1 },
    })
    const out = await runReminderCycle(db, now, { dryRun: true })
    expect(out.planned).toEqual([
      expect.objectContaining({ type: 'suspend', channel: 'lms', kind: 'suspend_due:2027-01-10', alreadyHandled: true }),
    ])
    expect(writes).toEqual([])
  })

  it('skips plans whose access is already suspended', async () => {
    const { db } = fakeDb({
      payment_settings: { data: [] },
      payment_installments: { data: [inst('2027-01-06', plan('+919876543210', { access_suspended_at: '2027-01-09T00:00:00Z' }))] },
      student_payment_plans: { data: [] },
      payment_events: { count: 0 },
    })
    expect((await runReminderCycle(db, now, { dryRun: true })).planned).toEqual([])
  })

  it('reports class-start reminders', async () => {
    const { db } = fakeDb({
      payment_settings: { data: [] },
      payment_installments: { data: [] },
      student_payment_plans: { data: [plan('+919876543210')] },
      payment_events: { count: 0 },
    })
    expect((await runReminderCycle(db, now, { dryRun: true })).planned).toEqual([
      expect.objectContaining({ type: 'class_start', channel: 'whatsapp', dueDate: '2027-03-01' }),
    ])
  })
})
