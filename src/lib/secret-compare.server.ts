import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Constant-time comparison. Both sides are hashed to a fixed 32 bytes first,
 * so neither the content nor the length of the expected secret leaks through
 * timing, and timingSafeEqual never sees buffers of different lengths.
 */
export function secretMatches(
  provided: string | null | undefined,
  expected: string | undefined,
): boolean {
  if (!expected || !provided) return false;
  const a = createHash("sha256").update(provided, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}
