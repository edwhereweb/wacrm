import { describe, expect, it, vi } from 'vitest'
import { changeLmsAccess, hasOverdue, LmsAccessError } from './lms-access'

const cfg = { baseUrl: 'https://lms.example.com', apiKey: 'k' }
const target = { phone: '+91 98765 43210', email: null, lmsCourseId: 'c1', reason: 'overdue' }
const res = (status: number, body: unknown) =>
  vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body }) as unknown as typeof fetch

describe('changeLmsAccess', () => {
  it('posts to the action endpoint with the key and digits-only phone', async () => {
    const f = res(200, { status: 'suspended' })
    expect(await changeLmsAccess(cfg, 'suspend', target, f)).toBe('suspended')
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toBe('https://lms.example.com/api/v1/enrollments/suspend')
    expect(init.headers['x-api-key']).toBe('k')
    expect(JSON.parse(init.body)).toEqual({ phone: '+919876543210', courseId: 'c1', reason: 'overdue' })
  })
  it('treats an unknown learner as nothing to change (no retry)', async () => {
    expect(await changeLmsAccess(cfg, 'restore', target, res(404, { error: 'x' }))).toBe('user_not_found')
  })
  it('marks server errors retryable and auth errors not', async () => {
    await expect(changeLmsAccess(cfg, 'suspend', target, res(503, {}))).rejects.toMatchObject({ retryable: true })
    await expect(changeLmsAccess(cfg, 'suspend', target, res(403, { error: 'scope' }))).rejects.toMatchObject({ retryable: false })
  })
  it('wraps network failures as retryable', async () => {
    const f = vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch
    await expect(changeLmsAccess(cfg, 'suspend', target, f)).rejects.toBeInstanceOf(LmsAccessError)
    await expect(changeLmsAccess(cfg, 'suspend', target, f)).rejects.toMatchObject({ retryable: true })
  })
})

describe('hasOverdue', () => {
  const today = '2027-01-12'
  it('only counts pending installments already past due', () => {
    expect(hasOverdue([{ status: 'pending', due_date: '2027-01-11' }], today)).toBe(true)
    expect(hasOverdue([{ status: 'pending', due_date: '2027-01-12' }], today)).toBe(false)
    expect(hasOverdue([{ status: 'paid', due_date: '2026-12-01' }], today)).toBe(false)
    expect(hasOverdue([{ status: 'cancelled', due_date: '2026-12-01' }], today)).toBe(false)
  })
})
