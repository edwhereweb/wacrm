'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatAmount } from '@/lib/payments/schedule'
import type { PaymentsSummary } from '@/lib/payments/summary'
import { api, fieldClass } from './types'

type Summary = PaymentsSummary & { suspendedStudents: number; truncated: boolean }

function Card({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'bad' }) {
  return (
    <div className="rounded-xl border border-border p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone === 'bad' ? 'text-destructive' : ''}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  )
}

export function PaymentsOverview() {
  const now = new Date()
  const [month, setMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
  const [data, setData] = useState<Summary | null>(null)

  useEffect(() => {
    let live = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setData(null)
    api<Summary>(`/api/payments/summary?month=${month}`)
      .then((d) => live && setData(d))
      .catch((e) => toast.error(e.message))
    return () => {
      live = false
    }
  }, [month])

  const money = (n: number) => formatAmount(n)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input type="month" className={`${fieldClass} !w-44`} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        <a href={`/api/payments/export?month=${month}`}>
          <Button size="sm" variant="outline">Export {month} (CSV)</Button>
        </a>
        <a href="/api/payments/export?month=all">
          <Button size="sm" variant="ghost">Export everything</Button>
        </a>
      </div>

      {!data ? (
        <div className="flex justify-center py-12"><Loader2 className="animate-spin" /></div>
      ) : (
        <>
          {data.truncated && (
            <p className="text-sm text-amber-600">Very large account: only the first 5,000 installments were counted.</p>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card
              label={`Collected in ${month}`}
              value={money(data.collected.amount)}
              sub={`${data.collected.count} payments · QR ${money(data.collected.qr)} · Razorpay ${money(data.collected.razorpay)}`}
            />
            <Card
              label="Collection rate (due this month)"
              value={data.dueInMonth.rate === null ? '—' : `${data.dueInMonth.rate}%`}
              sub={`${money(data.dueInMonth.paid)} of ${money(data.dueInMonth.total)}`}
            />
            <Card label="Outstanding" value={money(data.outstanding.amount)} sub={`${data.outstanding.count} installments`} />
            <Card
              label="Overdue"
              value={money(data.overdue.amount)}
              sub={`${data.overdue.count} installments · ${data.suspendedStudents} students suspended`}
              tone={data.overdue.count > 0 ? 'bad' : undefined}
            />
          </div>
          <div className="text-sm text-muted-foreground">
            Due in the next 7 days: <span className="font-medium text-foreground">{money(data.upcoming7d.amount)}</span> ({data.upcoming7d.count} installments)
          </div>

          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Course</th>
                  <th className="px-3 py-2 text-right">Collected ({month})</th>
                  <th className="px-3 py-2 text-right">Outstanding</th>
                  <th className="px-3 py-2 text-right">Overdue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.byCourse.length === 0 && (
                  <tr><td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">Nothing yet.</td></tr>
                )}
                {data.byCourse.map((c) => (
                  <tr key={c.courseId}>
                    <td className="px-3 py-2">{c.title}</td>
                    <td className="px-3 py-2 text-right">{money(c.collected)}</td>
                    <td className="px-3 py-2 text-right">{money(c.outstanding)}</td>
                    <td className={`px-3 py-2 text-right ${c.overdue > 0 ? 'text-destructive' : ''}`}>{money(c.overdue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
