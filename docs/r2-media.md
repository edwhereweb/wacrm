# WhatsApp media on Cloudflare R2

`chat-media` and `flow-media` can live in R2 instead of Supabase Storage.
Avatars stay in Supabase. Messages stay in the database either way; only
the files and their URLs move.

## 1. Set up R2

1. Create a bucket, e.g. `wacrm-media`.
2. Under **Settings → Custom Domains**, connect a domain such as
   `media.yourdomain.com`. The `r2.dev` URL is rate limited and not meant
   for production.
3. Create an API token with **Object Read & Write** on that bucket only.
4. Add a CORS policy, using your app's origin:

```json
[
  {
    "AllowedOrigins": ["https://crm.yourdomain.com"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["content-type", "if-none-match"]
  }
]
```

As with the Supabase public buckets, anyone who has a file's URL can open it.

## 2. Move without losing anything

Supabase must be serving requests (not quota-restricted) for steps 2–5,
because a restricted project refuses file downloads.

1. Back up the database.
2. Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
   `R2_BUCKET` and `R2_PUBLIC_URL` in the deployment and redeploy. New
   files now go to R2; old ones still load from Supabase.
3. Put the same values, plus the Supabase URL and service-role key, in
   `.env.local`, then copy the old files:

   ```bash
   node --env-file=.env.local scripts/migrate-media-to-r2.mjs --dry-run
   node --env-file=.env.local scripts/migrate-media-to-r2.mjs
   ```

4. Edit the two URLs in `scripts/rewrite-media-urls.sql` and run it in the
   Supabase SQL Editor.
5. Check old and new attachments in the inbox, a template with a media
   header, and a flow that sends media.
6. Keep the Supabase copies for a few days. Then delete them:

   ```bash
   node --env-file=.env.local scripts/migrate-media-to-r2.mjs --delete-source
   ```

Links already shared outside the app that point at Supabase stop working
after step 6.
