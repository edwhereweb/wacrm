// ============================================================
// Region routing: which channel reaches a student.
//
// WhatsApp for the listed country calling codes (default India, "91");
// everyone else is notified by email. Matching is by dial-code PREFIX
// on the digits of the phone, longest code wins, so "1" (US/Canada) is
// not confused with "1242" (Bahamas) and "91" never matches "971".
// ============================================================

export type Channel = 'whatsapp' | 'email'

export const DEFAULT_DIAL_CODES = ['91']

/** Validate admin input: 1–30 distinct digit strings of 1–4 digits. */
export function parseDialCodes(input: unknown): string[] | null {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\s,;]+/)
      : null
  if (!raw) return null
  const codes = raw
    .map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c).trim().replace(/^\+/, '') : ''))
    .filter(Boolean)
  if (codes.length < 1 || codes.length > 30) return null
  if (!codes.every((c) => /^[1-9]\d{0,3}$/.test(c))) return null
  return [...new Set(codes)]
}

/** Channel for a phone number given the WhatsApp dial codes. */
export function channelForPhone(
  phone: string | null | undefined,
  dialCodes: string[] = DEFAULT_DIAL_CODES
): Channel {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (!digits) return 'whatsapp' // nothing to route on; the send will report the missing phone
  return dialCodes.some((c) => digits.startsWith(c)) ? 'whatsapp' : 'email'
}
