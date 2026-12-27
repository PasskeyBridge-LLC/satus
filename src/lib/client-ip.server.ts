import crypto from "node:crypto";

export const UNKNOWN_CLIENT_IP_KEY = "unknown";

function firstNonBlankHeaderValue(raw: string | null): string | null {
  if (!raw) return null;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

/**
 * Derive the caller's IP address from Vercel's trusted edge headers only
 * (`x-vercel-forwarded-for`, then `x-real-ip`). Untrusted client-supplied
 * headers such as `cf-connecting-ip` are ignored, and blank strings are
 * treated as missing.
 */
export function getTrustedClientIp(request: Request): string | null {
  return (
    firstNonBlankHeaderValue(request.headers.get("x-vercel-forwarded-for")) ??
    firstNonBlankHeaderValue(request.headers.get("x-real-ip"))
  );
}

/**
 * Return a 32-char SHA-256 hex prefix of the client IP, or `null` if blank or
 * absent. Raw IPs are never stored or passed to rate-limit tables.
 */
export function hashClientIp(ip: string | null): string | null {
  const normalized = ip?.trim() ?? "";
  if (!normalized) return null;
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 32);
}

/**
 * Stable rate-limit key for the caller. Uses the hashed trusted Vercel IP when
 * present, or a shared `"unknown"` fallback bucket so missing/blank headers
 * never skip rate limiting.
 */
export function rateLimitClientKey(request: Request): string {
  return hashClientIp(getTrustedClientIp(request)) ?? UNKNOWN_CLIENT_IP_KEY;
}
