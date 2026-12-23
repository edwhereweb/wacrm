import { afterEach, describe, expect, it, vi } from "vitest";
import { getR2Config, r2PresignPut } from "./r2";
import { mediaStorage } from "./media-store";

const config = {
  accountId: "acc",
  accessKeyId: "key",
  secretAccessKey: "secret",
  bucket: "media",
  publicUrl: "https://media.test",
};

function stubEnv() {
  vi.stubEnv("R2_ACCOUNT_ID", "acc");
  vi.stubEnv("R2_ACCESS_KEY_ID", "key");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
  vi.stubEnv("R2_BUCKET", "media");
  vi.stubEnv("R2_PUBLIC_URL", "https://media.test/");
}

afterEach(() => vi.unstubAllEnvs());

describe("R2 media storage", () => {
  it("stays off unless every variable is set", () => {
    stubEnv();
    vi.stubEnv("R2_BUCKET", "");
    const supabase = { from: vi.fn() };
    expect(getR2Config()).toBeNull();
    expect(mediaStorage(supabase)).toBe(supabase);
  });

  it("builds public URLs that keep the Supabase path layout", () => {
    stubEnv();
    const url = mediaStorage({ from: vi.fn() })
      .from("chat-media")
      .getPublicUrl("account-1/inbound/a.jpg").data.publicUrl;
    expect(url).toBe("https://media.test/chat-media/account-1/inbound/a.jpg");
  });

  it("refuses types the Supabase bucket would refuse", async () => {
    stubEnv();
    const { error } = await mediaStorage({ from: vi.fn() })
      .from("chat-media")
      .upload("account-1/x.html", new Uint8Array([1]), {
        contentType: "text/html",
        cacheControl: "3600",
        upsert: false,
      });
    expect(error?.message).toContain("not supported");
  });

  it("signs type and length into the upload URL", async () => {
    const { uploadUrl } = await r2PresignPut(config, "chat-media/a.jpg", "image/jpeg", 10);
    const params = new URL(uploadUrl).searchParams;
    expect(params.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host;if-none-match");
    expect(params.get("X-Amz-Expires")).toBe("300");
  });
});
