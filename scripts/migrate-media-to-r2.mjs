// Copy chat-media and flow-media from Supabase Storage to Cloudflare R2.
// Safe to re-run: files already on R2 with the same size are skipped.
//
//   node --env-file=.env.local scripts/migrate-media-to-r2.mjs --dry-run
//   node --env-file=.env.local scripts/migrate-media-to-r2.mjs
//   node --env-file=.env.local scripts/migrate-media-to-r2.mjs --delete-source
//
// --delete-source removes a Supabase file only after its R2 copy is
// verified, and refuses to run while messages still point at Supabase.
// See docs/r2-media.md for the full order of steps.

import { createClient } from '@supabase/supabase-js'
import { AwsClient } from 'aws4fetch'

const BUCKETS = ['chat-media', 'flow-media']
const dryRun = process.argv.includes('--dry-run')
const deleteSource = process.argv.includes('--delete-source')

function env(name) {
  const value = process.env[name]
  if (!value) {
    console.error(`Missing environment variable ${name}`)
    process.exit(1)
  }
  return value
}

const supabaseUrl = env('NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '')
const supabase = createClient(supabaseUrl, env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false },
})
const r2 = new AwsClient({
  accessKeyId: env('R2_ACCESS_KEY_ID'),
  secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
  service: 's3',
  region: 'auto',
})
const r2Base = `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com/${env('R2_BUCKET')}`
const r2Url = (key) => `${r2Base}/${key.split('/').map(encodeURIComponent).join('/')}`

async function* listFiles(bucket, prefix = '') {
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage
      .from(bucket)
      .list(prefix, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } })
    if (error) throw new Error(`Listing ${bucket}/${prefix}: ${error.message}`)
    for (const item of data) {
      const path = prefix ? `${prefix}/${item.name}` : item.name
      // Folders come back with a null id.
      if (item.id === null) yield* listFiles(bucket, path)
      else yield { path, size: item.metadata?.size, type: item.metadata?.mimetype }
    }
    if (data.length < 1000) return
  }
}

async function r2Size(key) {
  const res = await r2.fetch(r2Url(key), { method: 'HEAD', headers: { 'accept-encoding': 'identity' } })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`R2 check failed (${res.status})`)
  return Number(res.headers.get('content-length'))
}

async function copy(bucket, file) {
  const key = `${bucket}/${file.path}`
  if ((await r2Size(key)) === file.size) return false

  const { data, error } = await supabase.storage.from(bucket).download(file.path)
  if (error) throw new Error(`download: ${error.message}`)
  const res = await r2.fetch(r2Url(key), {
    method: 'PUT',
    body: Buffer.from(await data.arrayBuffer()),
    headers: {
      'content-type': file.type ?? 'application/octet-stream',
      'cache-control': 'public, max-age=3600',
    },
  })
  if (!res.ok) throw new Error(`R2 upload failed (${res.status})`)
  if ((await r2Size(key)) !== file.size) throw new Error('size mismatch after upload')
  return true
}

if (deleteSource && !dryRun) {
  for (const bucket of BUCKETS) {
    const { count, error } = await supabase
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .like('media_url', `${supabaseUrl}/storage/v1/object/public/${bucket}/%`)
    if (error) throw new Error(error.message)
    if (count) {
      console.error(`${count} messages still point at Supabase ${bucket}. Run scripts/rewrite-media-urls.sql first.`)
      process.exit(1)
    }
  }
}

let failed = 0
for (const bucket of BUCKETS) {
  // Collect first: deleting while paging would skip files.
  const files = []
  for await (const file of listFiles(bucket)) files.push(file)
  const mb = files.reduce((sum, f) => sum + (f.size ?? 0), 0) / 1024 / 1024
  console.log(`${bucket}: ${files.length} files, ${mb.toFixed(1)} MB`)
  if (dryRun) continue

  let copied = 0
  let deleted = 0
  for (const file of files) {
    try {
      if (await copy(bucket, file)) copied++
      if (deleteSource) {
        const { error } = await supabase.storage.from(bucket).remove([file.path])
        if (error) throw new Error(`delete: ${error.message}`)
        deleted++
      }
    } catch (error) {
      failed++
      console.error(`  FAILED ${file.path}: ${error.message}`)
    }
  }
  console.log(`  copied ${copied}, already there ${files.length - copied}, deleted from Supabase ${deleted}`)
}

if (failed) {
  console.error(`${failed} files failed. Fix the cause and run again.`)
  process.exit(1)
}
