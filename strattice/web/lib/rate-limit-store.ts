// Better Auth rate-limit storage backed by D1, used via rateLimit.customStorage in lib/auth.ts.
//
// Two guarantees, both aimed at never letting the limiter break authentication:
//   1. Self-healing - if the `rateLimit` table doesn't exist yet (schema.sql / migration
//      0001 not applied), it is created on first use, so a missed migration can't lock users
//      out of sign-in/sign-up/reset/verify.
//   2. Fail-open - any storage error is swallowed so a rate-limit lookup can never throw
//      into the auth request. Worst case is "no limiting", never "no login".
//
// Implements atomic `consume` (single SQLite upsert) so concurrent bursts cannot bypass
// the window cap with stale reads.
import "server-only";
import { randomUUID } from "crypto";
import { d1Query } from "./d1";

const DDL = `create table if not exists rateLimit (
  id          text primary key,
  key         text unique,
  count       integer,
  lastRequest integer
)`;

async function withTable<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (String(e).includes("no such table: rateLimit")) {
      await d1Query(DDL);
      return fn();
    }
    throw e;
  }
}

export const rateLimitStore = {
  async consume(
    key: string,
    rule: { window: number; max: number },
  ): Promise<{ allowed: boolean; retryAfter: number | null }> {
    const now = Date.now();
    const windowMs = Math.max(1, rule.window) * 1000;
    try {
      const rows = await withTable(() =>
        d1Query<{ count: number; lastRequest: number }>(
          `insert into rateLimit(id, key, count, lastRequest) values (?,?,1,?)
           on conflict(key) do update set
             count = case
               when (? - coalesce(rateLimit.lastRequest, 0)) >= ? then 1
               else coalesce(rateLimit.count, 0) + 1
             end,
             lastRequest = case
               when (? - coalesce(rateLimit.lastRequest, 0)) >= ? then ?
               else rateLimit.lastRequest
             end
           returning count, lastRequest`,
          [randomUUID(), key, now, now, windowMs, now, windowMs, now],
        ),
      );
      const row = rows[0];
      if (!row) return { allowed: true, retryAfter: null };
      const count = Number(row.count);
      const lastRequest = Number(row.lastRequest);
      if (count > rule.max) {
        const retryAfter = Math.max(
          1,
          Math.ceil((lastRequest + windowMs - now) / 1000),
        );
        return { allowed: false, retryAfter };
      }
      return { allowed: true, retryAfter: null };
    } catch (e) {
      // Fail open: never block an auth request because the limiter's storage failed.
      console.error("[rate-limit] consume failed; allowing request:", String(e));
      return { allowed: true, retryAfter: null };
    }
  },
};
