'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatAmount } from '@/lib/payments/schedule'
import { api, fieldClass, type PaymentCourse } from './types'

interface PlanDraft { label: string; count: string; total: string }

export function CoursesManager({ canManage }: { canManage: boolean }) {
  const [courses, setCourses] = useState<PaymentCourse[] | null>(null)
  const [grace, setGrace] = useState<number>(2)
  const [biz, setBiz] = useState({ business_name: '', business_address: '', business_tax_id: '', gst_rate: '0', gst_split: 'igst', whatsapp_dial_codes: '91' })
  const [emailOk, setEmailOk] = useState(true)
  const [title, setTitle] = useState('')
  const [price, setPrice] = useState('')
  const [lmsId, setLmsId] = useState('')
  const [plans, setPlans] = useState<PlanDraft[]>([{ label: 'Full payment', count: '1', total: '' }])

  const load = useCallback(async () => {
    const [c, s] = await Promise.all([
      api<{ courses: PaymentCourse[] }>('/api/payments/courses'),
      api<{ grace_days: number; business_name: string; business_address: string; business_tax_id: string; gst_rate: number; gst_split: string; whatsapp_dial_codes: string[]; email_configured: boolean }>('/api/payments/settings'),
    ])
    setCourses(c.courses)
    setGrace(s.grace_days)
    setBiz({ business_name: s.business_name, business_address: s.business_address, business_tax_id: s.business_tax_id, gst_rate: String(s.gst_rate), gst_split: s.gst_split, whatsapp_dial_codes: s.whatsapp_dial_codes.join(', ') })
    setEmailOk(s.email_configured)
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch((e) => toast.error(e.message))
  }, [load])

  const create = async () => {
    try {
      await api('/api/payments/courses', {
        method: 'POST',
        json: {
          title,
          list_price: Number(price),
          lms_course_id: lmsId || undefined,
          plans: plans
            .filter((p) => p.label && Number(p.total) > 0)
            .map((p) => ({ label: p.label, installment_count: Number(p.count), total_amount: Number(p.total) })),
        },
      })
      toast.success('Course created')
      setTitle(''); setPrice(''); setLmsId('')
      setPlans([{ label: 'Full payment', count: '1', total: '' }])
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed')
    }
  }

  const saveGrace = async (v: number) => {
    try {
      await api('/api/payments/settings', { method: 'PUT', json: { grace_days: v } })
      setGrace(v)
      toast.success('Grace period saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed')
    }
  }

  const saveBiz = async () => {
    try {
      await api('/api/payments/settings', { method: 'PUT', json: { ...biz, gst_rate: Number(biz.gst_rate || 0) } })
      toast.success('Settings saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed')
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 rounded-xl border border-border p-4 text-sm">
        <span>Grace period after due date</span>
        <select
          className="h-8 rounded-lg border border-input bg-transparent px-2"
          value={grace}
          disabled={!canManage}
          onChange={(e) => saveGrace(Number(e.target.value))}
        >
          {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n} day{n === 1 ? '' : 's'}</option>)}
        </select>
        <span className="text-muted-foreground">Max 3. Access should be suspended after this.</span>
      </div>

      {canManage && (
        <div className="space-y-2 rounded-xl border border-border p-4">
          <div className="text-sm font-medium">Invoice, GST &amp; region settings</div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Input placeholder="Business name" value={biz.business_name} onChange={(e) => setBiz({ ...biz, business_name: e.target.value })} />
            <Input placeholder="Address" value={biz.business_address} onChange={(e) => setBiz({ ...biz, business_address: e.target.value })} />
            <Input placeholder="GSTIN / tax id" value={biz.business_tax_id} onChange={(e) => setBiz({ ...biz, business_tax_id: e.target.value })} />
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <div>
              <label className="text-xs text-muted-foreground">GST % (0 = plain receipt; prices are GST-inclusive)</label>
              <Input type="number" min={0} max={28} value={biz.gst_rate} onChange={(e) => setBiz({ ...biz, gst_rate: e.target.value })} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">GST type</label>
              <select className={fieldClass} value={biz.gst_split} onChange={(e) => setBiz({ ...biz, gst_split: e.target.value })}>
                <option value="igst">IGST (other state)</option>
                <option value="cgst_sgst">CGST + SGST (same state)</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">WhatsApp country codes (others get email)</label>
              <Input value={biz.whatsapp_dial_codes} onChange={(e) => setBiz({ ...biz, whatsapp_dial_codes: e.target.value })} />
            </div>
          </div>
          {!emailOk && (
            <p className="text-xs text-amber-600">
              Email (SMTP_URL, PAYMENTS_EMAIL_FROM) is not configured — students outside the WhatsApp countries cannot be reminded.
            </p>
          )}
          <Button size="sm" variant="outline" onClick={saveBiz}>Save invoice &amp; region settings</Button>
        </div>
      )}

      {(courses ?? []).map((c) => (
        <div key={c.id} className="rounded-xl border border-border p-4">
          <div className="font-medium">{c.title} <span className="text-sm text-muted-foreground">· list {formatAmount(Number(c.list_price), c.currency)}</span></div>
          {!c.lms_course_id && (
            <div className="mt-1 text-xs text-amber-600">
              No LMS course id — overdue students&apos; access will NOT be suspended for this course.
            </div>
          )}
          <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
            {c.plans.map((p) => (
              <li key={p.id}>
                {p.label}: {p.installment_count}× {formatAmount(Number(p.total_amount) / p.installment_count, c.currency)} = {formatAmount(Number(p.total_amount), c.currency)}
              </li>
            ))}
            {c.plans.length === 0 && <li>No plans yet</li>}
          </ul>
        </div>
      ))}

      {canManage ? (
        <div className="space-y-3 rounded-xl border border-dashed border-border p-4">
          <div className="font-medium">Add course</div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Input placeholder="Course title" value={title} onChange={(e) => setTitle(e.target.value)} />
            <Input type="number" placeholder="List price ₹" value={price} onChange={(e) => setPrice(e.target.value)} />
            <Input placeholder="LMS course id (optional)" value={lmsId} onChange={(e) => setLmsId(e.target.value)} />
          </div>
          <div className="text-xs text-muted-foreground">
            Plans — enter the FIXED total for each (e.g. Full payment 40000; 3 months 42000).
          </div>
          {plans.map((p, i) => (
            <div key={i} className="grid grid-cols-3 gap-2">
              <Input placeholder="Label" value={p.label} onChange={(e) => setPlans(plans.map((x, j) => j === i ? { ...x, label: e.target.value } : x))} />
              <Input type="number" placeholder="Installments" value={p.count} onChange={(e) => setPlans(plans.map((x, j) => j === i ? { ...x, count: e.target.value } : x))} />
              <Input type="number" placeholder="Total ₹" value={p.total} onChange={(e) => setPlans(plans.map((x, j) => j === i ? { ...x, total: e.target.value } : x))} />
            </div>
          ))}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setPlans([...plans, { label: '', count: '2', total: '' }])}>Add plan</Button>
            <Button size="sm" disabled={!title || !(Number(price) > 0)} onClick={create}>Create course</Button>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Only admins can add courses and plans.</p>
      )}
    </div>
  )
}
