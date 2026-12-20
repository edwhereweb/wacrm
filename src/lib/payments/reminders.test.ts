import { describe, expect, it } from 'vitest'
import { templateKeyFor } from './reminders'

describe('templateKeyFor', () => {
  it('maps reminder kinds to templates', () => {
    expect(templateKeyFor('reminder_d2')).toBe('reminder_d2')
    expect(templateKeyFor('reminder_d1')).toBe('reminder_d1')
    expect(templateKeyFor('reminder_due')).toBe('reminder_due')
    expect(templateKeyFor('overdue_1')).toBe('overdue')
    expect(templateKeyFor('overdue_3')).toBe('overdue')
  })
  it('never sends a message for suspend_due', () => {
    expect(templateKeyFor('suspend_due')).toBeNull()
  })
})
