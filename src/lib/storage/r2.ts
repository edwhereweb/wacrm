/**
 * Cloudflare R2 backend for WhatsApp media. Server only — it holds the
 * R2 secret key.
 *
 * Opt-in: with any of the R2_* variables unset, `getR2Config()` returns
 * null and every caller keeps using Supabase Storage. Object keys keep
 * the Supabase layout (`<bucket>/account-<id>/...`), so migrating an
 * existing file only changes the URL prefix. See docs/r2-media.md.
 */
import { AwsClient } from "aws4fetch";

/** The buckets that move to R2. Avatars stay in Supabase. */
export const R2_MEDIA_BUCKETS = ["chat-media", "flow-media"] as const;
export type R2MediaBucket = (typeof R2_MEDIA_BUCKETS)[number];

const DOCUMENT_TYPES = [
  "application/pdf",
  "application/vnd.ms-powerpoint",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
];

/**
 * R2 has no per-bucket MIME allow-list, so this repeats the Supabase
 * ones (migrations 039 and 061). Without it a sender could park an HTML
 * page on the public media domain.
 */
const ALLOWED_TYPES: Record<R2MediaBucket, ReadonlySet<string>> = {
  "chat-media": new Set([
    "image/png", "image/jpeg", "image/webp", "image/gif",
    "video/mp4", "video/3gpp", "video/3gp", "video/quicktime",
    "audio/ogg", "audio/mpeg", "audio/aac", "audio/mp4", "audio/amr", "audio/opus",
    ...DOCUMENT_TYPES,
  ]),
  "flow-media": new Set([
    "image/png", "image/jpeg", "image/webp",
    "video/mp4", "video/3gpp",
    "audio/ogg", "audio/mpeg", "audio/mp4", "audio/amr", "audio/aac",
    ...DOCUMENT_TYPES,
  ]),
};

export function isR2MediaBucket(value: unknown): value is R2MediaBucket {
  return R2_MEDIA_BUCKETS.includes(value as R2MediaBucket);
}

export function isAllowedMediaType(bucket: R2MediaBucket, contentType: string): boolean {
  return ALLOWED_TYPES[bucket].has(contentType.split(";")[0].trim().toLowerCase());
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Public base URL of the R2 bucket (custom domain), no trailing slash. */
  publicUrl: string;
}

export function getR2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET;
  const publicUrl = process.env.R2_PUBLIC_URL?.replace(/\/+$/, "");
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicUrl) {
    return null;
  }
  return { accountId, accessKeyId, secretAccessKey, bucket, publicUrl };
}

function client(config: R2Config): AwsClient {
  return new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: "auto",
  });
}

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

function objectUrl(config: R2Config, key: string): string {
  return `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}/${encodeKey(key)}`;
}

export function r2PublicUrl(config: R2Config, key: string): string {
  return `${config.publicUrl}/${encodeKey(key)}`;
}

export async function r2Put(
  config: R2Config,
  key: string,
  body: Uint8Array | Blob,
  contentType: string,
): Promise<void> {
  const res = await client(config).fetch(objectUrl(config, key), {
    method: "PUT",
    body: body as BodyInit,
    headers: { "content-type": contentType, "cache-control": "public, max-age=3600" },
  });
  if (!res.ok) throw new Error(`R2 upload failed (${res.status})`);
}

export async function r2Delete(config: R2Config, key: string): Promise<void> {
  const res = await client(config).fetch(objectUrl(config, key), { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`R2 delete failed (${res.status})`);
}

/**
 * A 5-minute URL the browser can PUT one file to. Type and length are
 * part of the signature, so it can't be reused for a bigger or different
 * kind of file. Uploading direct keeps large files off the app server
 * (Vercel caps request bodies at 4.5 MB).
 */
export async function r2PresignPut(
  config: R2Config,
  key: string,
  contentType: string,
  size: number,
): Promise<{ uploadUrl: string; headers: Record<string, string> }> {
  const url = new URL(objectUrl(config, key));
  url.searchParams.set("X-Amz-Expires", "300");
  const signed = await client(config).sign(url.toString(), {
    method: "PUT",
    headers: { "content-type": contentType, "content-length": String(size) },
    aws: { signQuery: true, allHeaders: true },
  });
  // The browser sets Content-Length itself.
  return { uploadUrl: signed.url, headers: { "content-type": contentType } };
}
