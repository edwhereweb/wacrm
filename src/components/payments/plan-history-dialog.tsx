'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { api } from './types'

interface PlanEvent {
  id: string
  kind: string
  status: 'pending' | 'sent' | 'failed' | 'recorded'
  attempts: number
  error: string | null
  detail: Record<string, unknown> | null
  due_date: string | null
  created_at: string
}

const KIND_LABEL: Record<string, string> = {
  plan_created: 'Plan created',
  plan_cancelled: 'Plan cancelled',
  reminder_d2: 'Reminder (2 days before)',
  reminder_d1: 'Reminder (1 day before)',
  reminder_due: 'Reminder (due today)',
  class_start: 'Class-start reminder',
  marked_paid: 'Marked paid',
  paid_confirmation: 'Payment confirmation',
  extended: 'Due date extended',
  card_link_sent: 'Card link sent',
  access_restored: 'Access restored',
  access_restore_failed: 'Access restore failed',
  razorpay_amount_mismatch: 'Razorpay short payment (not settled)',
  retry_requested: 'Retry requested',
}

export function kindLabel(kind: string): string {
  if (kind.startsWith('overdue_')) return `Overdue reminder (day ${kind.slice(8)})`
  if (kind.startsWith('suspend_due')) return 'Access suspension'
  return KIND_LABEL[kind] ?? kind
}

const STATUS_VARIANT = {
  sent: 'secondary',
  recorded: 'outline',
  pending: 'outline',
  failed: 'destructive',
} as const

export function PlanHistoryDialog({
  planId,
  title,
  onClose,
}: {
  planId: string | null
  title: string
  onClose: () => void
}) {
  const [events, setEvents] = useState<PlanEvent[] | null>(null)

  useEffect(() => {
    if (!planId) return
    let live = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEvents(null)
    api<{ events: PlanEvent[] }>(`/api/payments/plans/${planId}/events`)
      .then((d) => live && setEvents(d.events))
      .catch((e) => {
        toast.error(e.message)
        if (live) setEvents([])
      })
    return () => {
      live = false
    }
  }, [planId])

  return (
    <Dialog open={!!planId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>History</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        {events === null ? (
          <div className="flex justify-center py-8"><Loader2 className="animate-spin" /></div>
        ) : events.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nothing recorded yet.</p>
        ) : (
          <ul className="max-h-96 space-y-2 overflow-y-auto pr-1">
            {events.map((e) => {
              const channel = (e.detail as { channel?: string } | null)?.channel
              return (
                <li key={e.id} className="rounded-lg border border-border px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{kindLabel(e.kind)}</span>
                    <Badge variant={STATUS_VARIANT[e.status]}>{e.status}</Badge>
                    {channel && <span className="text-xs text-muted-foreground">via {channel}</span>}
                    {e.attempts > 1 && <span className="text-xs text-muted-foreground">attempt {e.attempts}</span>}
                    <span className="ml-auto text-xs text-muted-foreground">
                      {new Date(e.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                  </div>
                  {e.error && <div className="mt-1 break-words text-xs text-destructive">{e.error}</div>}
                </li>
              )
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
