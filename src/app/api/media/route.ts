// Browser media uploads when R2 is configured.
//   POST { bucket, fileName, contentType, size, hash } → a presigned upload URL
// Answers { provider: 'supabase' } when R2 is off, and the browser then
// talks to Supabase Storage as before.

import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { buildMediaPath, buildSharedMediaPath, MEDIA_MAX_BYTES } from '@/lib/storage/upload-media'
import {
  getR2Config,
  isAllowedMediaType,
  isR2MediaBucket,
  r2PresignPut,
  r2PublicUrl,
} from '@/lib/storage/r2'

const bad = (error: string) => NextResponse.json({ error }, { status: 400 })

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`media-upload:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)

    const config = getR2Config()
    if (!config) return NextResponse.json({ provider: 'supabase' })

    const { bucket, fileName, contentType, size, hash } = await request.json().catch(() => ({}))
    if (!isR2MediaBucket(bucket) || typeof fileName !== 'string' || typeof contentType !== 'string') {
      return bad('Invalid upload request')
    }
    if (!isAllowedMediaType(bucket, contentType)) return bad(`File type ${contentType} is not supported`)
    if (!Number.isInteger(size) || size <= 0 || size > MEDIA_MAX_BYTES) return bad('File is too large')

    const path =
      typeof hash === 'string' && /^[0-9a-f]{32}$/.test(hash)
        ? buildSharedMediaPath(accountId, fileName, hash)
        : buildMediaPath(accountId, fileName)
    const key = `${bucket}/${path}`
    const signed = await r2PresignPut(config, key, contentType, size)
    return NextResponse.json({ provider: 'r2', path, publicUrl: r2PublicUrl(config, key), ...signed })
  } catch (err) {
    return toErrorResponse(err)
  }
}
