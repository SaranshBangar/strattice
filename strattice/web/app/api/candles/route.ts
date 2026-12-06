// Proxy for Binance public klines (free, no key, faster + deeper history than
// CoinDCX). Accepts legacy CoinDCX pair names (I-BTC_INR / B-BTC_USDT) and maps
// them to Binance USDT symbols, so existing callers keep working unchanged.
// Caches upstream for 5s so many pollers cost one fetch. Display/analysis only;
// orders execute on the user's linked exchange (bot side, not here).
import { NextResponse } from "next/server";
import { toBinanceSymbol } from "@/lib/binance";
import { rateLimit, clientIp } from "@/lib/rate-limit";

const INTERVALS = new Set([
  "1m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "6h",
  "1d",
  "1w",
]);

export async function GET(req: Request) {
  // Open, unauthenticated proxy - cap per-IP volume so it can't be turned into a free
  // amplifier. 240/min clears realistic chart polling and best-strategy bursts.
  if (!rateLimit(`candles:${clientIp(req)}`, 240, 60_000)) {
    return NextResponse.json(
      { error: "rate limited" },
      { status: 429, headers: { "Retry-After": "60" } },
    );
  }

  const { searchParams } = new URL(req.url);
  const pair = (searchParams.get("pair") || "I-BTC_INR").toUpperCase();
  const interval = searchParams.get("interval") || "15m";
  const limit = Math.min(
    1000,
    Math.max(10, Number(searchParams.get("limit")) || 200),
  );

  if (!/^[A-Z0-9_-]{3,24}$/.test(pair))
    return NextResponse.json({ error: "invalid pair" }, { status: 400 });
  const symbol = toBinanceSymbol(pair);
  if (!symbol)
    return NextResponse.json({ error: "invalid pair" }, { status: 400 });
  if (!INTERVALS.has(interval))
    return NextResponse.json({ error: "invalid interval" }, { status: 400 });

  // Try mirrors in order so one upstream outage doesn't blank every chart.
  // data-api.binance.vision = official public market-data mirror, not geo-blocked (451)
  // from US regions like api.binance.com is; api.binance.us is the last-ditch fallback.
  const path = `/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const hosts = [
    "https://data-api.binance.vision",
    "https://api.binance.com",
    "https://api.binance.us",
  ];
  let lastStatus = 0;
  for (const host of hosts) {
    try {
      const r = await fetch(host + path, {
        next: { revalidate: 5 },
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(8_000),
      });
      if (!r.ok) {
        lastStatus = r.status;
        // Invalid symbol / client error will fail on every mirror; stop amplifying.
        if (r.status === 400 || r.status === 404) {
          return NextResponse.json(
            { error: "unknown symbol" },
            { status: 400 },
          );
        }
        continue; // try the next mirror
      }
      const data = await r.json();
      // Binance klines: oldest-first arrays [openTime, open, high, low, close, volume, ...]
      const candles = (Array.isArray(data) ? data : []).map(
        (k: (string | number)[]) => ({
          t: Number(k[0]),
          o: Number(k[1]),
          h: Number(k[2]),
          l: Number(k[3]),
          c: Number(k[4]),
          v: Number(k[5]),
        }),
      );
      return NextResponse.json(
        { pair, symbol, interval, candles },
        {
          headers: {
            "Cache-Control":
              "public, s-maxage=5, stale-while-revalidate=30",
          },
        },
      );
    } catch {
      lastStatus = 0; // network error; fall through to the next mirror
    }
  }
  return NextResponse.json(
    { error: lastStatus ? `upstream ${lastStatus}` : "fetch failed" },
    { status: 502 },
  );
}
