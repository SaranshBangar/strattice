// USD -> display-currency conversion backed by D1 `fx_rates` cache with a 12h refresh
// and built-in baseline fallback so chart prices and currency conversion stay online
// even when external FX APIs fail or time out.
import { d1Query } from "@/lib/d1";

export const FX_TTL_SECONDS = 12 * 60 * 60;

export const BASELINE_USD_RATES: Record<string, number> = {
  USD: 1,
  INR: 85,
  EUR: 0.92,
  GBP: 0.79,
  SGD: 1.34,
  AED: 3.67,
  AUD: 1.54,
  CAD: 1.39,
  JPY: 152,
  CHF: 0.88,
};

const FX_DDL = `create table if not exists fx_rates (
  base       text primary key,
  rates_json text not null,
  updated_at integer not null
)`;

async function withFxTable<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (String(e).includes("no such table: fx_rates")) {
      await d1Query(FX_DDL);
      return fn();
    }
    throw e;
  }
}

export type FxSnapshot = {
  rates: Record<string, number>;
  updatedAt: number;
  source: "d1" | "upstream" | "d1-stale" | "fallback";
};

function sanitizeRates(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== "object") return null;
  const src = raw as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(src)) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) out[k.toUpperCase()] = n;
  }
  if (!out.INR || !out.USD) return null;
  return out;
}

export async function getUsdRates(): Promise<FxSnapshot> {
  const nowSec = Math.floor(Date.now() / 1000);
  let cachedRates: Record<string, number> | null = null;
  let cachedAt = 0;

  try {
    const rows = await withFxTable(() =>
      d1Query<{ rates_json: string; updated_at: number }>(
        "select rates_json, updated_at from fx_rates where base = 'USD'",
      ),
    );
    const row = rows[0];
    if (row) {
      cachedRates = sanitizeRates(JSON.parse(row.rates_json));
      cachedAt = Number(row.updated_at) || 0;
      if (cachedRates && nowSec - cachedAt < FX_TTL_SECONDS) {
        return { rates: cachedRates, updatedAt: cachedAt, source: "d1" };
      }
    }
  } catch {
    // Proceed to upstream / baseline fallback if D1 lookup fails.
  }

  try {
    const r = await fetch("https://open.er-api.com/v6/latest/USD", {
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    });
    if (r.ok) {
      const j = await r.json();
      const fresh = sanitizeRates(j?.rates);
      if (fresh) {
        try {
          await withFxTable(() =>
            d1Query(
              `insert into fx_rates(base, rates_json, updated_at) values ('USD', ?, ?)
               on conflict(base) do update set rates_json=excluded.rates_json, updated_at=excluded.updated_at`,
              [JSON.stringify(fresh), nowSec],
            ),
          );
        } catch {
          // Non-fatal: still return fresh rates.
        }
        return { rates: fresh, updatedAt: nowSec, source: "upstream" };
      }
    }
  } catch {
    // Upstream unreachable; fall back cleanly below.
  }

  if (cachedRates) {
    return { rates: cachedRates, updatedAt: cachedAt, source: "d1-stale" };
  }
  return { rates: { ...BASELINE_USD_RATES }, updatedAt: 0, source: "fallback" };
}

export async function usdRate(code: string): Promise<number | null> {
  const c = code.toUpperCase();
  if (c === "USD") return 1;
  const { rates } = await getUsdRates();
  const rate = Number(rates[c]);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}
