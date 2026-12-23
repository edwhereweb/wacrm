/**
 * Server-side choice of where media bytes go: R2 when configured,
 * otherwise the Supabase Storage client passed in. Both answer the same
 * `upload` / `getPublicUrl` shape.
 */
import type { MirrorStorage } from "@/lib/whatsapp/mirror-inbound-media";
import { getR2Config, isAllowedMediaType, isR2MediaBucket, r2PublicUrl, r2Put } from "./r2";

export function mediaStorage(supabaseStorage: MirrorStorage): MirrorStorage {
  const config = getR2Config();
  if (!config) return supabaseStorage;

  return {
    from(bucket) {
      return {
        async upload(path, body, options) {
          if (!isR2MediaBucket(bucket) || !isAllowedMediaType(bucket, options.contentType)) {
            return { error: { message: `mime type ${options.contentType} is not supported` } };
          }
          try {
            await r2Put(config, `${bucket}/${path}`, body, options.contentType);
            return { error: null };
          } catch (error) {
            return { error: { message: error instanceof Error ? error.message : String(error) } };
          }
        },
        getPublicUrl(path) {
          return { data: { publicUrl: r2PublicUrl(config, `${bucket}/${path}`) } };
        },
      };
    },
  };
}
