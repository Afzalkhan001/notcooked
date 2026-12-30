import { headers } from "next/headers";

const buckets = new Map<string, { count: number; resetAt: number }>();

/** Fixed-window limiter keyed by action and client address. Returns false when exhausted. */
export async function allowAttempt(action: string, limit = 5, windowMs = 60_000) {
  const forwarded = (await headers()).get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() ?? "local";
  const id = `${action}:${ip}`;
  const now = Date.now();

  const bucket = buckets.get(id);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(id, { count: 1, resetAt: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}
