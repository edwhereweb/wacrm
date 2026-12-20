import type { InstallmentState } from '@/lib/payments/schedule'

export interface TrackerInstallment {
  id: string
  seq: number
  amount: number
  due_date: string
  status: 'pending' | 'paid' | 'cancelled'
  state: InstallmentState
  paid_at: string | null
  payment_ref: string | null
  extension_count: number
  paid_via: 'manual' | 'razorpay' | null
  invoice_number: string | null
  invoice_url: string | null
}

export interface TrackerPlan {
  id: string
  plan_label: string
  total_amount: number
  class_start_date: string
  status: 'active' | 'completed' | 'cancelled'
  is_custom: boolean
  access_suspended_at: string | null
  failed_reminders: { count: number; kind: string; error: string | null; at: string } | null
  notes: string | null
  grace_days_effective: number
  contact: { id: string; name: string | null; phone: string | null } | null
  course: { id: string; title: string; currency: string } | null
  installments: TrackerInstallment[]
}

export interface CoursePlanOption {
  id: string
  label: string
  installment_count: number
  total_amount: number
  interval_months: number
  is_active: boolean
}

export interface PaymentCourse {
  id: string
  title: string
  lms_course_id: string | null
  list_price: number
  currency: string
  is_active: boolean
  plans: CoursePlanOption[]
}

export const fieldClass =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'

export async function api<T>(
  url: string,
  init?: RequestInit & { json?: unknown },
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.json ? JSON.stringify(init.json) : init?.body,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`)
  return data as T
}
