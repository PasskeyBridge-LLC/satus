import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  UNKNOWN_CLIENT_IP_KEY,
  getTrustedClientIp,
  hashClientIp,
  rateLimitClientKey,
} from "./client-ip.server";

function req(headers: Record<string, string> = {}): Request {
  return new Request("https://satus.sh/api/public/test", { headers });
}

function sha256Prefix(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 32);
}

describe("client-ip.server", () => {
  it("prefers x-vercel-forwarded-for and takes the first non-blank comma-separated entry", () => {
    expect(
      getTrustedClientIp(
        req({
          "x-vercel-forwarded-for": " 203.0.113.10 , 10.0.0.1 ",
          "x-real-ip": "198.51.100.2",
          "cf-connecting-ip": "192.0.2.3",
          "x-forwarded-for": "192.0.2.4",
        }),
      ),
    ).toBe("203.0.113.10");
  });

  it("falls back to x-real-ip when x-vercel-forwarded-for is absent or blank", () => {
    expect(
      getTrustedClientIp(
        req({
          "x-real-ip": " 198.51.100.7 ",
          "cf-connecting-ip": "192.0.2.3",
        }),
      ),
    ).toBe("198.51.100.7");

    expect(
      getTrustedClientIp(
        req({
          "x-vercel-forwarded-for": "  ,  ",
          "x-real-ip": "198.51.100.8",
          "cf-connecting-ip": "192.0.2.3",
        }),
      ),
    ).toBe("198.51.100.8");
  });

  it("ignores cf-connecting-ip and x-forwarded-for and treats blank headers as missing", () => {
    expect(getTrustedClientIp(req({ "cf-connecting-ip": "192.0.2.9" }))).toBeNull();
    expect(getTrustedClientIp(req({ "cf-connecting-ip": "" }))).toBeNull();
    expect(getTrustedClientIp(req({ "x-forwarded-for": "192.0.2.10" }))).toBeNull();
    expect(
      getTrustedClientIp(
        req({
          "x-vercel-forwarded-for": "   ",
          "x-real-ip": "",
        }),
      ),
    ).toBeNull();
  });

  it("hashes non-blank IPs to a 32-char sha256 hex prefix and returns null for blank/null", () => {
    expect(hashClientIp("203.0.113.10")).toBe(sha256Prefix("203.0.113.10"));
    expect(hashClientIp(" 203.0.113.10 ")).toBe(sha256Prefix("203.0.113.10"));
    expect(hashClientIp("")).toBeNull();
    expect(hashClientIp("   ")).toBeNull();
    expect(hashClientIp(null)).toBeNull();
  });

  it("returns the unknown fallback rate-limit key when no trusted IP is available", () => {
    expect(rateLimitClientKey(req())).toBe(UNKNOWN_CLIENT_IP_KEY);
    expect(rateLimitClientKey(req({ "cf-connecting-ip": "" }))).toBe(UNKNOWN_CLIENT_IP_KEY);
    expect(rateLimitClientKey(req({ "cf-connecting-ip": "192.0.2.99" }))).toBe(
      UNKNOWN_CLIENT_IP_KEY,
    );
    expect(
      rateLimitClientKey(
        req({
          "x-vercel-forwarded-for": "203.0.113.10",
          "cf-connecting-ip": "192.0.2.99",
        }),
      ),
    ).toBe(sha256Prefix("203.0.113.10"));
  });
});
