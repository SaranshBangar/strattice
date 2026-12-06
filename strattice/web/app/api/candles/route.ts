// Proxy for Binance public klines (free, no key) backed by a D1 `market_candles`
// cache (populated by the worker on 1d pairs and refreshed lazily on misses).
// Serves fresh D1 1d bars directly and falls back to stale D1 bars if all Binance
// mirrors are temporarily unreachable.
import { NextResponse } from "next/server";
import { toBinanceSymbol } from "@/lib/binance";
import { d1Query } from "@/lib/d1";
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

const D1_FRESH_S = 600;
const CACHE_HEADERS_BASE = {
  "Cache-Control": "public, s-maxage=5, stale-while-revalidate=30",
};

type CandlePoint = { t: number; o: number; h: number; l: number; c: number; v: number };

const CANDLE_DDL = `create table if not exists market_candles (
  exchange   text not null,
  pair       text not null,
  interval   text not null,
  bars_json  text not null,
  updated_at integer not null,
  primary key (exchange, pair, interval)
)`;

function binancePairId(symbol: string, rawPair: string): string {
  return symbol.endsWith("USDT")
    ? `B-${symbol.slice(0, -4)}_USDT`
    : rawPair;
}

function decodeCachedBars(raw: string): CandlePoint[] {
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr)) return [];
  const out: CandlePoint[] = [];
  for (const row of arr) {
    if (Array.isArray(row) && row.length >= 6) {
      out.push({
        t: Number(row[0]),
        o: Number(row[1]),
        h: Number(row[2]),
        l: Number(row[3]),
        c: Number(row[4]),
        v: Number(row[5]),
      });
    } else if (row && typeof row === "object" && "t" in row) {
      out.push({
        t: Number(row.t),
        o: Number(row.o),
        h: Number(row.h),
        l: Number(row.l),
        c: Number(row.c),
        v: Number(row.v),
      });
    }
  }
  return out;
}

async function readD1Candles(
  d1Pair: string,
  interval: string,
): Promise<{ bars: CandlePoint[]; updatedAt: number } | null> {
  try {
    const rows = await d1Query<{ bars_json: string; updated_at: number }>(
      "select bars_json, updated_at from market_candles where exchange = 'binance' and pair = ? and interval = ?",
      [d1Pair, interval],
    );
    const row = rows[0];
    if (!row) return null;
    const bars = decodeCachedBars(row.bars_json);
    if (!bars.length) return null;
    return { bars, updatedAt: Number(row.updated_at) || 0 };
  } catch {
    return null;
  }
}

async function writeD1Candles(
  d1Pair: string,
  interval: string,
  candles: CandlePoint[],
): Promise<void> {
  if (!candles.length) return;
  const compact = candles.slice(-260).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]);
  const nowS = Math.floor(Date.now() / 1000);
  const sql = `insert into market_candles(exchange, pair, interval, bars_json, updated_at) values ('binance', ?, ?, ?, ?)
    on conflict(exchange, pair, interval) do update set bars_json=excluded.bars_json, updated_at=excluded.updated_at`;
  const params = [d1Pair, interval, JSON.stringify(compact), nowS];
  try {
    await d1Query(sql, params);
  } catch (e) {
    if (String(e).includes("no such table: market_candles")) {
      try {
        await d1Query(CANDLE_DDL);
        await d1Query(sql, params);
      } catch {}
    }
  }
}

export async function GET(req: Request) {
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

  const d1Pair = binancePairId(symbol, pair);
  const nowS = Math.floor(Date.now() / 1000);
  let staleD1: CandlePoint[] | null = null;

  if (interval === "1d" && limit <= 260) {
    const hit = await readD1Candles(d1Pair, interval);
    if (hit && hit.bars.length >= limit) {
      if (nowS - hit.updatedAt < D1_FRESH_S) {
        return NextResponse.json(
          { pair, symbol, interval, candles: hit.bars.slice(-limit) },
          { headers: { ...CACHE_HEADERS_BASE, "X-Candle-Source": "d1-cache" } },
        );
      }
      staleD1 = hit.bars.slice(-limit);
    }
  }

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
        if (r.status === 400 || r.status === 404) {
          return NextResponse.json(
            { error: "unknown symbol" },
            { status: 400 },
          );
        }
        continue;
      }
      const data = await r.json();
      const candles: CandlePoint[] = (Array.isArray(data) ? data : []).map(
        (k: (string | number)[]) => ({
          t: Number(k[0]),
          o: Number(k[1]),
          h: Number(k[2]),
          l: Number(k[3]),
          c: Number(k[4]),
          v: Number(k[5]),
        }),
      );
      if (interval === "1d" && candles.length >= 50) {
        void writeD1Candles(d1Pair, interval, candles);
      }
      return NextResponse.json(
        { pair, symbol, interval, candles },
        {
          headers: { ...CACHE_HEADERS_BASE, "X-Candle-Source": "binance" },
        },
      );
    } catch {
      lastStatus = 0;
    }
  }

  if (staleD1) {
    return NextResponse.json(
      { pair, symbol, interval, candles: staleD1 },
      { headers: { ...CACHE_HEADERS_BASE, "X-Candle-Source": "d1-stale" } },
    );
  }

  return NextResponse.json(
    { error: lastStatus ? `upstream ${lastStatus}` : "fetch failed" },
    { status: 502 },
  );
}
