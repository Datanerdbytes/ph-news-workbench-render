import { bearerMatches } from "./safe-compare";

export function hasCronSecret() {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret);
}

export function isCronRequest(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  // Constant-time compare — strict === would leak CRON_SECRET via timing.
  return bearerMatches(request.headers.get("authorization") ?? undefined, secret);
}
