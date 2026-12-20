import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { bad, intInRange, readJson } from '@/lib/payments/api'
import { isEmailConfigured } from '@/lib/payments/email'
import { parseDialCodes } from '@/lib/payments/region'
import {
  DEFAULT_GRACE_DAYS,
  MAX_GRACE_DAYS,
} from '@/lib/payments/schedule'

/** GET /api/payments/settings — account default grace days. */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data } = await supabase
      .from('payment_settings')
      .select('grace_days, business_name, business_address, business_tax_id, gst_rate, gst_split, whatsapp_dial_codes')
      .eq('account_id', accountId)
      .maybeSingle()
    return NextResponse.json({
      grace_days: data?.grace_days ?? DEFAULT_GRACE_DAYS,
      business_name: data?.business_name ?? '',
      business_address: data?.business_address ?? '',
      business_tax_id: data?.business_tax_id ?? '',
      gst_rate: Number(data?.gst_rate ?? 0),
      gst_split: data?.gst_split ?? 'igst',
      whatsapp_dial_codes: data?.whatsapp_dial_codes ?? ['91'],
      email_configured: isEmailConfigured(),
      max_grace_days: MAX_GRACE_DAYS,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/payments/settings (admin+) — { grace_days: 0..3 }. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const body = await readJson(request)
    // Partial update: only the fields sent are changed.
    const patch: Record<string, unknown> = { account_id: accountId }
    if (body && 'grace_days' in body) {
      const grace = intInRange(body.grace_days, 0, MAX_GRACE_DAYS)
      if (grace === null) return bad(`grace_days must be 0–${MAX_GRACE_DAYS}`)
      patch.grace_days = grace
    }
    for (const [key, max] of [
      ['business_name', 120],
      ['business_address', 400],
      ['business_tax_id', 40],
    ] as const) {
      if (body && key in body) {
        const v = body[key]
        if (v != null && typeof v !== 'string') return bad(`${key} must be text`)
        patch[key] = typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
      }
    }
    if (body && 'gst_rate' in body) {
      const rate = Number(body.gst_rate)
      if (!Number.isFinite(rate) || rate < 0 || rate > 28) return bad('gst_rate must be 0–28')
      patch.gst_rate = Math.round(rate * 100) / 100
    }
    if (body && 'gst_split' in body) {
      if (body.gst_split !== 'igst' && body.gst_split !== 'cgst_sgst') return bad('gst_split must be igst or cgst_sgst')
      patch.gst_split = body.gst_split
    }
    if (body && 'whatsapp_dial_codes' in body) {
      const codes = parseDialCodes(body.whatsapp_dial_codes)
      if (!codes) return bad('whatsapp_dial_codes must be 1–30 country calling codes (digits only)')
      patch.whatsapp_dial_codes = codes
    }
    if (Object.keys(patch).length === 1) return bad('Nothing to update')
    const { error } = await supabase
      .from('payment_settings')
      .upsert(patch, { onConflict: 'account_id' })
    if (error) return bad(error.message, 500)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
