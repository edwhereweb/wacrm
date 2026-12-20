import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  buildInstallments,
  clampGraceDays,
  diffDays,
  installmentState,
  localNow,
  reminderKindFor,
  splitAmount,
  validateExtension,
} from './schedule';

describe('splitAmount', () => {
  it('splits evenly', () => {
    expect(splitAmount(42000, 3)).toEqual([14000, 14000, 14000]);
  });
  it('puts the remainder on the first installments and sums exactly', () => {
    const parts = splitAmount(100, 3);
    expect(parts).toEqual([33.34, 33.33, 33.33]);
    expect(Math.round(parts.reduce((a, b) => a + b, 0) * 100)).toBe(10000);
  });
  it('rejects bad input', () => {
    expect(() => splitAmount(100, 0)).toThrow();
    expect(() => splitAmount(0, 2)).toThrow();
  });
});

describe('date maths', () => {
  it('addMonths clamps to month end', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-15', 2)).toBe('2027-01-15');
  });
  it('diffDays / addDays', () => {
    expect(diffDays('2026-12-20', '2026-12-22')).toBe(2);
    expect(diffDays('2026-12-22', '2026-12-20')).toBe(-2);
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });
  it('localNow uses the business timezone, not UTC', () => {
    // 20:00 UTC on the 20th is already 01:30 on the 21st in IST.
    const n = localNow(new Date('2026-12-20T20:00:00Z'), 'Asia/Kolkata');
    expect(n).toEqual({ date: '2026-12-21', hour: 1 });
  });
});

describe('buildInstallments', () => {
  it('builds monthly dated rows from the first due date', () => {
    expect(
      buildInstallments({ total: 42000, count: 3, firstDueDate: '2027-01-10' })
    ).toEqual([
      { seq: 1, amount: 14000, dueDate: '2027-01-10' },
      { seq: 2, amount: 14000, dueDate: '2027-02-10' },
      { seq: 3, amount: 14000, dueDate: '2027-03-10' },
    ]);
  });
  it('full pay is a single installment of the fixed amount', () => {
    expect(
      buildInstallments({ total: 40000, count: 1, firstDueDate: '2027-01-10' })
    ).toEqual([{ seq: 1, amount: 40000, dueDate: '2027-01-10' }]);
  });
});

describe('reminderKindFor', () => {
  const due = '2027-01-10';
  it('walks the reminder ladder', () => {
    expect(reminderKindFor(due, '2027-01-07', 2)).toBeNull();
    expect(reminderKindFor(due, '2027-01-08', 2)).toBe('reminder_d2');
    expect(reminderKindFor(due, '2027-01-09', 2)).toBe('reminder_d1');
    expect(reminderKindFor(due, '2027-01-10', 2)).toBe('reminder_due');
    expect(reminderKindFor(due, '2027-01-11', 2)).toBe('overdue_1');
    expect(reminderKindFor(due, '2027-01-12', 2)).toBe('overdue_2');
    expect(reminderKindFor(due, '2027-01-13', 2)).toBe('suspend_due');
    // Keeps asking once past grace, so a missed day still suspends.
    expect(reminderKindFor(due, '2027-01-14', 2)).toBe('suspend_due');
    expect(reminderKindFor(due, '2027-02-20', 2)).toBe('suspend_due');
  });
  it('grace 0 suspends the day after due', () => {
    expect(reminderKindFor(due, '2027-01-11', 0)).toBe('suspend_due');
  });
});

describe('installmentState', () => {
  it('classifies pending installments', () => {
    expect(installmentState('pending', '2027-01-10', '2027-01-09', 2)).toBe('upcoming');
    expect(installmentState('pending', '2027-01-10', '2027-01-10', 2)).toBe('due_today');
    expect(installmentState('pending', '2027-01-10', '2027-01-12', 2)).toBe('overdue');
    expect(installmentState('pending', '2027-01-10', '2027-01-13', 2)).toBe('suspend_due');
    expect(installmentState('paid', '2027-01-10', '2027-01-13', 2)).toBe('paid');
  });
});

describe('validateExtension', () => {
  it('allows one forward extension within 30 days', () => {
    expect(
      validateExtension({ currentDue: '2027-01-10', newDue: '2027-01-20', extensionCount: 0 })
    ).toBeNull();
  });
  it('rejects repeats, backwards and over-long extensions', () => {
    expect(
      validateExtension({ currentDue: '2027-01-10', newDue: '2027-01-20', extensionCount: 1 })
    ).toMatch(/already/);
    expect(
      validateExtension({ currentDue: '2027-01-10', newDue: '2027-01-10', extensionCount: 0 })
    ).toMatch(/after/);
    expect(
      validateExtension({ currentDue: '2027-01-10', newDue: '2027-03-10', extensionCount: 0 })
    ).toMatch(/30 days/);
  });
});

describe('clampGraceDays', () => {
  it('caps at 3 and defaults to 2', () => {
    expect(clampGraceDays(9)).toBe(3);
    expect(clampGraceDays(-1)).toBe(0);
    expect(clampGraceDays(null)).toBe(2);
  });
});
