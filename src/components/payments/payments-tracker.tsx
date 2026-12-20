'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { formatAmount, formatDisplayDate, type InstallmentState } from '@/lib/payments/schedule'
import { NewPlanDialog } from './new-plan-dialog'
import { api, fieldClass, type TrackerInstallment, type TrackerPlan } from './types'

const STATE_LABEL: Record<InstallmentState, string> = {
  paid: 'Paid',
  cancelled: 'Cancelled',
  upcoming: 'Upcoming',
  due_today: 'Due today',
  overdue: 'Overdue (grace)',
  suspend_due: 'Past grace period',
}
const STATE_VARIANT: Record<InstallmentState, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  paid: 'secondary',
  cancelled: 'outline',
  upcoming: 'outline',
  due_today: 'default',
  overdue: 'destructive',
  suspend_due: 'destructive',
}

type Action =
  | { kind: 'pay'; plan: TrackerPlan; inst: TrackerInstallment }
  | { kind: 'extend'; plan: TrackerPlan; inst: TrackerInstallment }
  | { kind: 'cancel'; plan: TrackerPlan }

export function PaymentsTracker() {
  const [plans, setPlans] = useState<TrackerPlan[] | null>(null)
  const [status, setStatus] = useState<'active' | 'completed' | 'cancelled'>('active')
  const [filter, setFilter] = useState<'all' | 'attention'>('all')
  const [action, setAction] = useState<Action | null>(null)
  const [newOpen, setNewOpen] = useState(false)
  const [rzp, setRzp] = useState(false)

  const load = useCallback(async () => {
    try {
      const d = await api<{ plans: TrackerPlan[]; razorpay_enabled: boolean }>(`/api/payments/plans?status=${status}`)
      setPlans(d.plans)
      setRzp(d.razorpay_enabled)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load')
      setPlans([])
    }
  }, [status])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const sendCardLink = async (installmentId: string) => {
    try {
      const r = await api<{ url: string; sent: boolean; error: string | null }>(
        `/api/payments/installments/${installmentId}/card-link`,
        { method: 'POST' },
      )
      if (r.sent) toast.success('Card payment link sent on WhatsApp')
      else {
        await navigator.clipboard?.writeText(r.url).catch(() => {})
        toast.warning(`Link created (copied) but WhatsApp send failed${r.error ? `: ${r.error}` : ''}`)
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed')
    }
  }

  const needsAttention = (p: TrackerPlan) =>
    p.installments.some((i) => ['due_today', 'overdue', 'suspend_due'].includes(i.state))
  const shown = (plans ?? []).filter((p) => filter === 'all' || needsAttention(p))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(['active', 'completed', 'cancelled'] as const).map((s) => (
          <Button
            key={s}
            size="sm"
            variant={status === s ? 'default' : 'outline'}
            onClick={() => setStatus(s)}
          >
            {s[0].toUpperCase() + s.slice(1)}
          </Button>
        ))}
        <label className="ml-2 flex items-center gap-1.5 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={filter === 'attention'}
            onChange={(e) => setFilter(e.target.checked ? 'attention' : 'all')}
          />
          Needs attention
        </label>
        <Button size="sm" className="ml-auto" onClick={() => setNewOpen(true)}>
          New payment plan
        </Button>
      </div>

      {plans === null ? (
        <div className="flex justify-center py-12"><Loader2 className="animate-spin" /></div>
      ) : shown.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">No payment plans here.</p>
      ) : (
        <div className="space-y-3">
          {shown.map((p) => (
            <div key={p.id} className="rounded-xl border border-border p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-medium">{p.contact?.name || p.contact?.phone || 'Unknown'}</div>
                  <div className="text-sm text-muted-foreground">
                    {p.course?.title} · {p.plan_label}
                    {p.is_custom && ' (custom)'} ·{' '}
                    {formatAmount(Number(p.total_amount), p.course?.currency)} · class starts{' '}
                    {formatDisplayDate(p.class_start_date)}
                  </div>
                  {p.access_suspended_at && (
                    <Badge variant="destructive" className="mt-1">
                      Course access suspended
                    </Badge>
                  )}
                  {p.notes && <div className="mt-1 text-xs text-muted-foreground">{p.notes}</div>}
                </div>
                {p.status === 'active' && (
                  <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'cancel', plan: p })}>
                    Cancel plan
                  </Button>
                )}
              </div>
              <div className="mt-3 divide-y divide-border rounded-lg border border-border">
                {p.installments.map((i) => (
                  <div key={i.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                    <span className="w-6 text-muted-foreground">#{i.seq}</span>
                    <span className="w-24 font-medium">{formatAmount(Number(i.amount), p.course?.currency)}</span>
                    <span className="w-28">{formatDisplayDate(i.due_date)}</span>
                    <Badge variant={STATE_VARIANT[i.state]}>{STATE_LABEL[i.state]}</Badge>
                    {i.status === 'paid' && (
                      <span className="text-xs text-muted-foreground">
                        {i.paid_via === 'razorpay' ? 'Razorpay' : 'QR'}
                        {i.payment_ref && ` · ref ${i.payment_ref}`}
                      </span>
                    )}
                    {i.invoice_url && (
                      <a href={i.invoice_url} target="_blank" rel="noreferrer" className="text-xs underline">
                        Invoice {i.invoice_number}
                      </a>
                    )}
                    {i.status === 'pending' && p.status === 'active' && (
                      <span className="ml-auto flex gap-2">
                        {rzp && (
                          <Button size="sm" variant="outline" onClick={() => sendCardLink(i.id)}>
                            Card link
                          </Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => setAction({ kind: 'pay', plan: p, inst: i })}>
                          Mark paid
                        </Button>
                        {i.extension_count === 0 && (
                          <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'extend', plan: p, inst: i })}>
                            Extend
                          </Button>
                        )}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <NewPlanDialog open={newOpen} onOpenChange={setNewOpen} onCreated={load} />
      <ActionDialog action={action} onClose={() => setAction(null)} onDone={load} />
    </div>
  )
}

function ActionDialog({
  action,
  onClose,
  onDone,
}: {
  action: Action | null
  onClose: () => void
  onDone: () => void
}) {
  const [text, setText] = useState('')
  const [date, setDate] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setText(''); setDate(''); setBusy(false)
  }, [action])

  if (!action) return null

  const submit = async () => {
    setBusy(true)
    try {
      if (action.kind === 'pay') {
        const r = await api<{ confirmation: string }>(`/api/payments/installments/${action.inst.id}/pay`, {
          method: 'POST', json: { payment_ref: text },
        })
        if (r.confirmation === 'failed') toast.warning('Marked paid, but the WhatsApp confirmation failed to send')
        else toast.success('Marked paid')
      } else if (action.kind === 'extend') {
        await api(`/api/payments/installments/${action.inst.id}/extend`, {
          method: 'POST', json: { new_due_date: date, reason: text },
        })
        toast.success('Due date extended')
      } else {
        await api(`/api/payments/plans/${action.plan.id}/cancel`, { method: 'POST' })
        toast.success('Plan cancelled')
      }
      onClose(); onDone()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed')
      setBusy(false)
    }
  }

  const title = { pay: 'Mark installment paid', extend: 'Extend due date', cancel: 'Cancel this plan?' }[action.kind]
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {action.kind === 'pay' && 'Sends the “payment received” WhatsApp message to the student.'}
            {action.kind === 'extend' && 'One extension per installment, up to 30 days. This is logged with your name.'}
            {action.kind === 'cancel' && 'Stops all reminders. Paid installments are kept as the record.'}
          </DialogDescription>
        </DialogHeader>
        {action.kind === 'pay' && (
          <Input placeholder="UPI / transaction reference (optional)" value={text} onChange={(e) => setText(e.target.value)} />
        )}
        {action.kind === 'extend' && (
          <div className="space-y-2">
            <input type="date" className={fieldClass} value={date} onChange={(e) => setDate(e.target.value)} />
            <Input placeholder="Reason (required)" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Back</Button>
          <Button
            disabled={busy || (action.kind === 'extend' && (!date || text.trim().length < 3))}
            variant={action.kind === 'cancel' ? 'destructive' : 'default'}
            onClick={submit}
          >
            {busy && <Loader2 className="mr-1 size-4 animate-spin" />}
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
