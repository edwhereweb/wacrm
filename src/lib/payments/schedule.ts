// ============================================================
// Payment schedule maths — pure, no I/O, unit-testable.
//
// Dates are plain 'YYYY-MM-DD' strings in the business timezone
// (default Asia/Kolkata) so "due today" never drifts with the
// server's UTC clock.
// ============================================================

export const MAX_GRACE_DAYS = 3;
export const DEFAULT_GRACE_DAYS = 2;
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/** Reminder kinds sent before/at/after the due date. */
export type ReminderKind =
  | 'reminder_d2'
  | 'reminder_d1'
  | 'reminder_due'
  | `overdue_${number}`
  | 'suspend_due';

const DAY_MS = 24 * 60 * 60 * 1000;

function parseDate(d: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) throw new Error(`Invalid date "${d}" (expected YYYY-MM-DD)`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Today's date (YYYY-MM-DD) and hour-of-day in `timeZone`. */
export function localNow(
  now: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE
): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
  };
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function diffDays(from: string, to: string): number {
  return Math.round((parseDate(to) - parseDate(from)) / DAY_MS);
}

export function addDays(date: string, days: number): string {
  return formatDate(parseDate(date) + days * DAY_MS);
}

/**
 * Add calendar months, clamping to the last day of the target month
 * (31 Jan + 1 month = 28/29 Feb), so a monthly plan never skips one.
 */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const ty = Math.floor(total / 12);
  const tm = total % 12;
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return formatDate(Date.UTC(ty, tm, Math.min(d, lastDay)));
}

/**
 * Split `total` into `count` installments in paise-accurate steps.
 * Any remainder goes to the FIRST installments, so they sum exactly
 * to `total` (e.g. 100.00 / 3 = 33.34, 33.33, 33.33).
 */
export function splitAmount(total: number, count: number): number[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('installment count must be a positive integer');
  }
  const cents = Math.round(total * 100);
  if (cents <= 0) throw new Error('total must be positive');
  const base = Math.floor(cents / count);
  const rem = cents - base * count;
  return Array.from({ length: count }, (_, i) =>
    (base + (i < rem ? 1 : 0)) / 100
  );
}

export interface BuiltInstallment {
  seq: number;
  amount: number;
  dueDate: string;
}

/**
 * Build the dated installments. The first falls on `firstDueDate`
 * (normally the class start date), then every `intervalMonths`.
 */
export function buildInstallments(opts: {
  total: number;
  count: number;
  firstDueDate: string;
  intervalMonths?: number;
}): BuiltInstallment[] {
  const interval = opts.intervalMonths ?? 1;
  return splitAmount(opts.total, opts.count).map((amount, i) => ({
    seq: i + 1,
    amount,
    dueDate: addMonths(opts.firstDueDate, i * interval),
  }));
}

export function clampGraceDays(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return DEFAULT_GRACE_DAYS;
  return Math.min(Math.max(Math.trunc(value), 0), MAX_GRACE_DAYS);
}

/**
 * Which reminder (if any) an unpaid installment should receive today.
 *
 *   2 days before  → reminder_d2
 *   1 day before   → reminder_d1
 *   due day        → reminder_due
 *   1..grace after → overdue_<n>
 *   past grace     → suspend_due (EVERY later day too, so a day of LMS
 *                    downtime can never leave an overdue student with
 *                    access; the cron skips plans already suspended)
 *
 * Only the CURRENT day's kind is returned: a missed cron run does not
 * back-fill stale reminders.
 */
export function reminderKindFor(
  dueDate: string,
  today: string,
  graceDays: number
): ReminderKind | null {
  const days = diffDays(today, dueDate); // >0 = still ahead
  if (days === 2) return 'reminder_d2';
  if (days === 1) return 'reminder_d1';
  if (days === 0) return 'reminder_due';
  if (days < 0) {
    const late = -days;
    if (late <= graceDays) return `overdue_${late}`;
    return 'suspend_due';
  }
  return null;
}

export type InstallmentState =
  | 'paid'
  | 'cancelled'
  | 'upcoming'
  | 'due_today'
  | 'overdue'
  | 'suspend_due';

/** Tracker label for an installment (UI + filters). */
export function installmentState(
  status: 'pending' | 'paid' | 'cancelled',
  dueDate: string,
  today: string,
  graceDays: number
): InstallmentState {
  if (status === 'paid') return 'paid';
  if (status === 'cancelled') return 'cancelled';
  const late = diffDays(dueDate, today);
  if (late < 0) return 'upcoming';
  if (late === 0) return 'due_today';
  return late > graceDays ? 'suspend_due' : 'overdue';
}

/** Max extension window, so "extend" can't silently become "forgive". */
export const MAX_EXTENSION_DAYS = 30;

/** Validate a due-date extension; returns an error message or null. */
export function validateExtension(opts: {
  currentDue: string;
  newDue: string;
  extensionCount: number;
}): string | null {
  if (opts.extensionCount >= 1) {
    return 'This installment has already been extended once';
  }
  const delta = diffDays(opts.currentDue, opts.newDue);
  if (delta <= 0) return 'New due date must be after the current due date';
  if (delta > MAX_EXTENSION_DAYS) {
    return `Extension cannot exceed ${MAX_EXTENSION_DAYS} days`;
  }
  return null;
}

/** "₹14,000" style amount for WhatsApp bodies. */
export function formatAmount(amount: number, currency = 'INR'): string {
  const symbol = currency === 'INR' ? '₹' : `${currency} `;
  return `${symbol}${amount.toLocaleString('en-IN', {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** "25 Dec 2026" for WhatsApp bodies. */
export function formatDisplayDate(date: string): string {
  return new Date(parseDate(date)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
