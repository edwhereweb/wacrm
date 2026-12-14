// ============================================================
// Click-to-WhatsApp ad attribution.
//
// When someone starts a chat from a Meta ad, the first inbound
// message carries a `referral` object (ad id, headline, URL and the
// click id). We keep it on the contact so leads can be counted and
// filtered per ad — e.g. Kerala vs UAE ad sets — and so automations
// can react to "came from an ad":
//   - tags `from-ad` and `ad:<ad id>` (tag_added automations run)
//   - text custom fields "Ad ID", "Ad headline", "Ad URL",
//     "CTWA click ID" (latest ad wins)
// Best-effort: attribution must never block message processing.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveImportTagIds } from '@/lib/contacts/resolve-import-tags'
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events'

export interface MetaReferral {
  source_url?: string
  source_id?: string
  source_type?: string
  headline?: string
  body?: string
  media_type?: string
  ctwa_clid?: string
}

export const AD_FIELD_NAMES = {
  source_id: 'Ad ID',
  headline: 'Ad headline',
  source_url: 'Ad URL',
  ctwa_clid: 'CTWA click ID',
} as const

type AdFieldKey = keyof typeof AD_FIELD_NAMES

const MAX_VALUE_LENGTH = 500

/** Field values worth storing, trimmed; only ads (not posts) get a per-ad tag. */
export function referralValues(referral: MetaReferral): {
  values: Partial<Record<AdFieldKey, string>>
  tags: string[]
} {
  const values: Partial<Record<AdFieldKey, string>> = {}
  for (const key of Object.keys(AD_FIELD_NAMES) as AdFieldKey[]) {
    const raw = referral[key]
    if (typeof raw === 'string' && raw.trim()) {
      values[key] = raw.trim().slice(0, MAX_VALUE_LENGTH)
    }
  }
  const tags = ['from-ad']
  if (values.source_id && referral.source_type !== 'post') {
    tags.push(`ad:${values.source_id}`)
  }
  return { values, tags }
}

async function ensureTextFields(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  names: string[]
): Promise<Map<string, string>> {
  const { data: existing, error } = await db
    .from('custom_fields')
    .select('id, field_name')
    .eq('account_id', accountId)
    .in('field_name', names)
  if (error) throw new Error(`custom_fields read failed: ${error.message}`)

  const idByName = new Map<string, string>()
  for (const row of existing ?? []) {
    if (!idByName.has(row.field_name as string)) {
      idByName.set(row.field_name as string, row.id as string)
    }
  }

  const missing = names.filter((n) => !idByName.has(n))
  if (missing.length > 0) {
    const { data: created, error: insertError } = await db
      .from('custom_fields')
      .insert(
        missing.map((field_name) => ({
          user_id: userId,
          account_id: accountId,
          field_name,
          field_type: 'text',
        }))
      )
      .select('id, field_name')
    if (insertError) throw new Error(`custom_fields insert failed: ${insertError.message}`)
    for (const row of created ?? []) idByName.set(row.field_name as string, row.id as string)
  }
  return idByName
}

export async function recordAdReferral(
  db: SupabaseClient,
  params: {
    accountId: string
    configOwnerUserId: string
    contactId: string
    referral: MetaReferral
  }
): Promise<void> {
  try {
    const { values, tags } = referralValues(params.referral)

    const keys = Object.keys(values) as AdFieldKey[]
    if (keys.length > 0) {
      const fieldIds = await ensureTextFields(
        db,
        params.accountId,
        params.configOwnerUserId,
        keys.map((k) => AD_FIELD_NAMES[k])
      )
      const rows = keys
        .map((k) => ({
          contact_id: params.contactId,
          custom_field_id: fieldIds.get(AD_FIELD_NAMES[k]),
          value: values[k] as string,
        }))
        .filter((r): r is { contact_id: string; custom_field_id: string; value: string } =>
          Boolean(r.custom_field_id)
        )
      const { error } = await db
        .from('contact_custom_values')
        .upsert(rows, { onConflict: 'contact_id,custom_field_id' })
      if (error) throw new Error(`contact_custom_values upsert failed: ${error.message}`)
    }

    const { tagIdByKey } = await resolveImportTagIds(db, {
      accountId: params.accountId,
      userId: params.configOwnerUserId,
      tagNames: tags,
      canCreateTags: true,
    })
    for (const tagId of tagIdByKey.values()) {
      await addContactTagAndDispatch({
        db,
        accountId: params.accountId,
        contactId: params.contactId,
        tagId,
      })
    }
  } catch (err) {
    console.error('[webhook] ad referral not recorded:', err)
  }
}
