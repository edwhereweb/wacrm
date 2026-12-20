'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { formatAmount } from '@/lib/payments/schedule'
import { api, fieldClass, type PaymentCourse } from './types'

interface ContactHit { id: string; name: string | null; phone: string | null }

/** The counselor picks the plan FOR the student (no self-serve page). */
export function NewPlanDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onCreated: () => void
}) {
  const [courses, setCourses] = useState<PaymentCourse[]>([])
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<ContactHit[]>([])
  const [contact, setContact] = useState<ContactHit | null>(null)
  const [courseId, setCourseId] = useState('')
  const [planId, setPlanId] = useState('')
  const [custom, setCustom] = useState(false)
  const [cLabel, setCLabel] = useState('Custom plan')
  const [cTotal, setCTotal] = useState('')
  const [cCount, setCCount] = useState('2')
  const [classStart, setClassStart] = useState('')
  const [firstDue, setFirstDue] = useState('')
  const [grace, setGrace] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    api<{ courses: PaymentCourse[] }>('/api/payments/courses')
      .then((d) => setCourses(d.courses.filter((c) => c.is_active)))
      .catch((e) => toast.error(e.message))
  }, [open])

  useEffect(() => {
    const q = query.trim().replace(/[%,()]/g, '')
    if (q.length < 2 || contact) {
      setHits([])
      return
    }
    const t = setTimeout(async () => {
      const { data } = await createClient()
        .from('contacts')
        .select('id, name, phone')
        .or(`name.ilike.%${q}%,phone.ilike.%${q}%`)
        .limit(6)
      setHits((data ?? []) as ContactHit[])
    }, 250)
    return () => clearTimeout(t)
  }, [query, contact])

  const course = courses.find((c) => c.id === courseId)
  const plans = (course?.plans ?? []).filter((p) => p.is_active)
  const valid =
    contact && courseId && classStart && (custom ? Number(cTotal) > 0 && Number(cCount) >= 1 : planId)

  const submit = async () => {
    setBusy(true)
    try {
      const created = await api<{ warnings?: string[] }>('/api/payments/plans', {
        method: 'POST',
        json: {
          contact_id: contact!.id,
          course_id: courseId,
          class_start_date: classStart,
          ...(firstDue && { first_due_date: firstDue }),
          ...(grace !== '' && { grace_days: Number(grace) }),
          ...(notes.trim() && { notes }),
          ...(custom
            ? { custom: { label: cLabel, total_amount: Number(cTotal), installment_count: Number(cCount) } }
            : { plan_option_id: planId }),
        },
      })
      toast.success('Payment plan created')
      created.warnings?.forEach((w) => toast.warning(w, { duration: 10000 }))
      onOpenChange(false)
      onCreated()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New payment plan</DialogTitle>
          <DialogDescription>Choose the plan for the student — reminders start automatically.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-xs text-muted-foreground">Student</label>
            {contact ? (
              <div className="flex items-center justify-between rounded-lg border border-border px-2.5 py-1.5 text-sm">
                <span>{contact.name || contact.phone} {contact.name && <span className="text-muted-foreground">{contact.phone}</span>}</span>
                <button className="text-xs text-muted-foreground" onClick={() => { setContact(null); setQuery('') }}>change</button>
              </div>
            ) : (
              <>
                <Input placeholder="Search name or phone" value={query} onChange={(e) => setQuery(e.target.value)} />
                {hits.map((h) => (
                  <button key={h.id} className="mt-1 block w-full rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
                    onClick={() => setContact(h)}>
                    {h.name || '—'} <span className="text-muted-foreground">{h.phone}</span>
                  </button>
                ))}
              </>
            )}
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Course</label>
            <select className={fieldClass} value={courseId} onChange={(e) => { setCourseId(e.target.value); setPlanId('') }}>
              <option value="">Select course…</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </div>
          {course && (
            <div>
              <label className="text-xs text-muted-foreground">Plan</label>
              <select className={fieldClass} value={custom ? 'custom' : planId}
                onChange={(e) => { if (e.target.value === 'custom') { setCustom(true); setPlanId('') } else { setCustom(false); setPlanId(e.target.value) } }}>
                <option value="">Select plan…</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} — {p.installment_count}× {formatAmount(Number(p.total_amount) / p.installment_count, course.currency)} = {formatAmount(Number(p.total_amount), course.currency)}
                  </option>
                ))}
                <option value="custom">Custom plan for this student…</option>
              </select>
            </div>
          )}
          {custom && (
            <div className="grid grid-cols-3 gap-2">
              <Input placeholder="Label" value={cLabel} onChange={(e) => setCLabel(e.target.value)} />
              <Input type="number" placeholder="Total ₹" value={cTotal} onChange={(e) => setCTotal(e.target.value)} />
              <Input type="number" placeholder="Installments" value={cCount} onChange={(e) => setCCount(e.target.value)} />
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs text-muted-foreground">Class start date</label>
              <input type="date" className={fieldClass} value={classStart} onChange={(e) => setClassStart(e.target.value)} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">First due (default: class start)</label>
              <input type="date" className={fieldClass} value={firstDue} onChange={(e) => setFirstDue(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs text-muted-foreground">Grace days (0–3, blank = default)</label>
              <input type="number" min={0} max={3} className={fieldClass} value={grace} onChange={(e) => setGrace(e.target.value)} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Notes</label>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!valid || busy} onClick={submit}>
            {busy && <Loader2 className="mr-1 size-4 animate-spin" />}Create plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
