// Lightweight in-memory fixed-window limiter for public, unauthenticated routes that are
// NOT Better Auth endpoints (those use the DB-backed limiter in lib/auth.ts). State lives
// per-serverless-instance, so it caps a single hot instance rather than the whole fleet -
// enough to blunt a naive flood on a cache-fronted endpoint without paying a DB write per
// request. For anything security-sensitive, use the Better Auth limiter instead.
type Bucket = { count: number; reset: number };
const buckets = new Map<string, Bucket>();

const MAX_BUCKETS = 10_000;

/** True if the request is allowed; false once `max` is exceeded within `windowMs`. */
export function rateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  // Opportunistically prune expired buckets, then evict oldest if still over cap.
  if (buckets.size >= MAX_BUCKETS) {
    for (const [k, v] of buckets) if (now >= v.reset) buckets.delete(k);
    while (buckets.size >= MAX_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }
  const b = buckets.get(key);
  if (!b || now >= b.reset) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  if (b.count >= max) return false;
  b.count++;
  return true;
}

/** Best-effort client IP from trusted proxy headers (Vercel sets x-vercel-forwarded-for). */
export function clientIp(req: Request): string {
  const vff = req.headers.get("x-vercel-forwarded-for");
  if (vff) return vff.split(",")[0].trim();
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}
