import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Compare a presented `Authorization` header against the expected bearer
 * token in constant time.
 *
 * A strict `!==` comparison short-circuits on the first differing byte, which
 * leaks the token one character at a time to an attacker measuring response
 * latency. Hashing both sides first normalizes their lengths (timingSafeEqual
 * throws on unequal-length buffers) and makes the comparison independent of
 * where the strings differ.
 */
export function bearerMatches(
  presented: string | undefined,
  expectedToken: string
): boolean {
  if (!presented || !presented.startsWith("Bearer ")) return false;
  const presentedToken = presented.slice("Bearer ".length);
  if (!presentedToken) return false;
  const presentedDigest = createHash("sha256").update(presentedToken).digest();
  const expectedDigest = createHash("sha256").update(expectedToken).digest();
  return timingSafeEqual(presentedDigest, expectedDigest);
}
