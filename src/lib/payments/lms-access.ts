// ============================================================
// Suspend / restore a student's LMS course access for overdue
// payments (LMS: POST /api/v1/enrollments/suspend|restore, scope
// `enrollments:write`; both idempotent).
//
//  - Cron: an installment past its grace period → suspendPlanAccess().
//  - Paying / extending → restorePlanAccessIfCurrent(): restores only
//    when NO pending installment is still overdue.
//  - The cron also sweeps for suspended plans that are current again,
//    so a failed restore call (LMS down) retries instead of leaving a
//    paid student locked out.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { decrypt } from '@/lib/whatsapp/encryption'
import { LMS_TIMEOUT_MS } from '@/lib/lms/enrollments'
import { DEFAULT_TIMEZONE, localNow } from '@/lib/payments/schedule'

export type LmsAccessAction = 'suspend' | 'restore'

export type LmsAccessStatus =
  | 'suspended'
  | 'already_suspended'
  | 'restored'
  | 'already_active'
  | 'not_enrolled'
  | 'user_not_found'

export class LmsAccessError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
    this.name = 'LmsAccessError'
  }
}

export interface LmsAccessTarget {
  phone: string | null
  email: string | null
  lmsCourseId: string
  reason?: string
}

export async function changeLmsAccess(
  config: { baseUrl: string; apiKey: string },
  action: LmsAccessAction,
  target: LmsAccessTarget,
  fetchImpl: typeof fetch = fetch
): Promise<LmsAccessStatus> {
  const phone = target.phone?.replace(/\D/g, '')
  let res: Response
  try {
    res = await fetchImpl(`${config.baseUrl}/api/v1/enrollments/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey },
      body: JSON.stringify({
        ...(phone && { phone: `+${phone}` }),
        ...(target.email && { email: target.email }),
        courseId: target.lmsCourseId,
        ...(target.reason && { reason: target.reason }),
      }),
      signal: AbortSignal.timeout(LMS_TIMEOUT_MS),
    })
  } catch (err) {
    throw new LmsAccessError(
      `LMS unreachable: ${err instanceof Error ? err.message : String(err)}`,
      true
    )
  }
  const data = (await res.json().catch(() => ({}))) as {
    status?: string
    error?: string
  }
  if (res.status === 404) {
    // Learner has no LMS account: nothing to suspend or restore.
    return 'user_not_found'
  }
  if (!res.ok || !data.status) {
    // 401/403 = bad key or missing scope: retrying will not help.
    throw new LmsAccessError(
      `LMS ${action} failed (${res.status})${data.error ? `: ${data.error}` : ''}`,
      res.status >= 500 || res.status === 429
    )
  }
  return data.status as LmsAccessStatus
}

export async function loadLmsConfig(
  db: SupabaseClient,
  accountId: string
): Promise<{ baseUrl: string; apiKey: string } | null> {
  const { data } = await db
    .from('lms_configs')
    .select('base_url, api_key')
    .eq('account_id', accountId)
    .maybeSingle()
  if (!data?.base_url || !data.api_key) return null
  try {
    return { baseUrl: data.base_url as string, apiKey: decrypt(data.api_key as string) }
  } catch {
    return null
  }
}

interface PlanRow {
  id: string
  account_id: string
  status: string
  access_suspended_at: string | null
  contact: { email: string | null; phone: string | null } | { email: string | null; phone: string | null }[] | null
  course: { lms_course_id: string | null } | { lms_course_id: string | null }[] | null
}
const first = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? (v[0] ?? null) : v)

const PLAN_SELECT =
  'id, account_id, status, access_suspended_at, contact:contacts(email, phone), course:payment_courses(lms_course_id)'

export type PlanAccessResult =
  | { kind: 'changed'; status: LmsAccessStatus }
  | { kind: 'skipped'; reason: 'no_lms_course' | 'lms_not_configured' | 'not_suspended' | 'still_overdue' | 'plan_not_found' }

async function loadPlan(db: SupabaseClient, planId: string): Promise<PlanRow | null> {
  const { data } = await db.from('student_payment_plans').select(PLAN_SELECT).eq('id', planId).maybeSingle()
  return (data as unknown as PlanRow) ?? null
}

function targetOf(plan: PlanRow, reason?: string): LmsAccessTarget | null {
  const lmsCourseId = first(plan.course)?.lms_course_id
  const contact = first(plan.contact)
  if (!lmsCourseId || !(contact?.phone || contact?.email)) return null
  return { phone: contact.phone, email: contact.email, lmsCourseId, reason }
}

async function audit(
  db: SupabaseClient,
  plan: { id: string; account_id: string },
  kind: string,
  status: 'recorded' | 'failed',
  detail: Record<string, unknown>,
  error?: string
) {
  await db.from('payment_events').insert({
    account_id: plan.account_id,
    plan_id: plan.id,
    kind,
    status,
    detail,
    error: error?.slice(0, 500) ?? null,
  })
}

/** Cut access. Throws LmsAccessError on a failed call (caller retries). */
export async function suspendPlanAccess(
  db: SupabaseClient,
  planId: string,
  reason: string
): Promise<PlanAccessResult> {
  const plan = await loadPlan(db, planId)
  if (!plan) return { kind: 'skipped', reason: 'plan_not_found' }
  const target = targetOf(plan, reason)
  if (!target) return { kind: 'skipped', reason: 'no_lms_course' }
  const config = await loadLmsConfig(db, plan.account_id)
  if (!config) return { kind: 'skipped', reason: 'lms_not_configured' }

  const status = await changeLmsAccess(config, 'suspend', target)
  if (status === 'suspended' || status === 'already_suspended') {
    await db
      .from('student_payment_plans')
      .update({ access_suspended_at: new Date().toISOString() })
      .eq('id', plan.id)
  }
  return { kind: 'changed', status }
}

/** True when any pending installment is already past its due date. */
export function hasOverdue(
  installments: { status: string; due_date: string }[],
  today: string
): boolean {
  return installments.some((i) => i.status === 'pending' && i.due_date < today)
}

/**
 * Restore access if the plan is suspended AND nothing is overdue any
 * more. Never throws: a failure is audited and the cron sweep retries.
 */
export async function restorePlanAccessIfCurrent(
  db: SupabaseClient,
  planId: string,
  actorId: string | null = null,
  now: Date = new Date()
): Promise<PlanAccessResult> {
  try {
    const plan = await loadPlan(db, planId)
    if (!plan) return { kind: 'skipped', reason: 'plan_not_found' }
    if (!plan.access_suspended_at) return { kind: 'skipped', reason: 'not_suspended' }

    const { data: insts } = await db
      .from('payment_installments')
      .select('status, due_date')
      .eq('plan_id', plan.id)
      .eq('status', 'pending')
    const tz = process.env.PAYMENTS_TIMEZONE?.trim() || DEFAULT_TIMEZONE
    if (hasOverdue(insts ?? [], localNow(now, tz).date)) {
      return { kind: 'skipped', reason: 'still_overdue' }
    }

    const target = targetOf(plan)
    const config = await loadLmsConfig(db, plan.account_id)
    if (!target || !config) {
      return { kind: 'skipped', reason: target ? 'lms_not_configured' : 'no_lms_course' }
    }

    const status = await changeLmsAccess(config, 'restore', target)
    await db.from('student_payment_plans').update({ access_suspended_at: null }).eq('id', plan.id)
    await db.from('payment_events').insert({
      account_id: plan.account_id,
      plan_id: plan.id,
      kind: 'access_restored',
      status: 'recorded',
      actor_id: actorId,
      detail: { lms_status: status },
    })
    return { kind: 'changed', status }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[payments] restore access failed:', message)
    const plan = await loadPlan(db, planId).catch(() => null)
    if (plan) await audit(db, plan, 'access_restore_failed', 'failed', {}, message)
    return { kind: 'skipped', reason: 'plan_not_found' }
  }
}

/** Cron sweep: retry restores for suspended plans that are current again. */
export async function sweepRestores(db: SupabaseClient, now: Date = new Date()): Promise<number> {
  const { data: plans } = await db
    .from('student_payment_plans')
    .select('id')
    .not('access_suspended_at', 'is', null)
    .in('status', ['active', 'completed'])
    .limit(50)
  let restored = 0
  for (const p of plans ?? []) {
    const r = await restorePlanAccessIfCurrent(db, p.id as string, null, now)
    if (r.kind === 'changed') restored++
  }
  return restored
}
