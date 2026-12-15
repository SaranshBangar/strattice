// Pure Market Regime & Signal Radar helpers shared by /dashboard and /admin.
import type { BuiltinTemplate } from "./entitlements";
import {
  ENTRY,
  EXIT_SIGNAL,
  mergedParams,
  rsi,
  sma,
  stdev,
  type Candle,
  type SimTemplate,
} from "./strategy-sim";

const BYPASS_BTC_TEMPLATES = new Set<string>(["smart_dca", "rebalance_basket"]);

export interface BtcRegimeStatus {
  enabled: boolean;
  close: number | null;
  sma100: number | null;
  pctVsSma: number | null;
  blocking: boolean;
  label: string;
}

export interface StrategyRadarRow {
  template: string;
  market: string;
  signal: "BUY" | "SELL" | "HOLD";
  close: number | null;
  change30dPct: number | null;
  triggerHint: string;
  blockedByBtc: boolean;
  bypassesBtcFilter: boolean;
}

export function evaluateBtcRegime(
  btcCandles: Candle[] | null | undefined,
  enabled = true,
): BtcRegimeStatus {
  if (!btcCandles || btcCandles.length < 102) {
    return {
      enabled,
      close: null,
      sma100: null,
      pctVsSma: null,
      blocking: false,
      label: enabled
        ? "Waiting for 100d BTC candle history (fail-open)."
        : "BTC 100-day regime filter is turned OFF.",
    };
  }
  const closed = btcCandles.slice(0, -1);
  const closes = closed.map((c) => c.c);
  const lastIdx = closes.length - 1;
  const close = closes[lastIdx] ?? null;
  const line = sma(closes, lastIdx, 100);
  if (close === null || line === null || line <= 0) {
    return {
      enabled,
      close,
      sma100: line,
      pctVsSma: null,
      blocking: false,
      label: "BTC 100d SMA unavailable.",
    };
  }
  const pctVsSma = ((close - line) / line) * 100;
  const below = close < line;
  const blocking = enabled && below;
  const label = !enabled
    ? `BTC is ${Math.abs(pctVsSma).toFixed(1)}% ${below ? "below" : "above"} its 100d SMA (filter bypassed by your Settings).`
    : blocking
      ? `BTC is ${Math.abs(pctVsSma).toFixed(1)}% below its 100d SMA — trend BUY entries are paused to protect capital.`
      : `BTC is ${pctVsSma.toFixed(1)}% above its 100d SMA — trend entries are permitted.`;
  return { enabled, close, sma100: line, pctVsSma, blocking, label };
}

function describeProximity(
  template: string,
  candles: Candle[],
  closes: number[],
  end: number,
  params: Record<string, number>,
): string {
  const price = closes[end];
  if (!price || price <= 0) return "Waiting for price data";
  if (template === "bb_breakout") {
    const p = params.period ?? 20;
    const k = params.k ?? 2;
    const mid = sma(closes, end, p);
    const sd = stdev(closes, end, p);
    if (mid !== null && sd !== null) {
      const upper = mid + k * sd;
      const pct = ((upper - price) / price) * 100;
      return pct > 0
        ? `Needs +${pct.toFixed(1)}% to clear ${p}d upper Bollinger band`
        : "Above upper Bollinger band";
    }
  }
  if (template === "donchian_trend") {
    const n = params.entry_lookback ?? 20;
    if (end >= n) {
      let hi = -Infinity;
      for (let i = end - n; i < end; i++) hi = Math.max(hi, candles[i].h);
      if (Number.isFinite(hi) && hi > 0) {
        const pct = ((hi - price) / price) * 100;
        return pct > 0
          ? `Needs +${pct.toFixed(1)}% to break ${n}d high`
          : `At/above ${n}d breakout high`;
      }
    }
  }
  if (template === "smart_dca") {
    const ma = sma(closes, end, params.ma_period ?? 20);
    const r = rsi(closes, end, params.rsi_period ?? 14);
    const dipTarget = ma ? ma * (1 - (params.dip_pct ?? 0.05)) : null;
    const parts: string[] = [];
    if (dipTarget && dipTarget > 0) {
      const pct = ((price - dipTarget) / price) * 100;
      parts.push(
        pct > 0
          ? `${pct.toFixed(1)}% above dip-buy band`
          : "Inside dip-buy zone",
      );
    }
    if (r !== null) parts.push(`RSI ${r.toFixed(0)} (buy <= ${params.rsi_buy ?? 38})`);
    if (parts.length) return parts.join(" · ");
  }
  if (template === "rebalance_basket") {
    const ma = sma(closes, end, params.anchor_period ?? 30);
    const band = params.rebalance_band ?? 0.06;
    if (ma && ma > 0) {
      const diff = ((price - ma) / ma) * 100;
      return `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}% vs ${params.anchor_period ?? 30}d anchor (band ±${(band * 100).toFixed(0)}%)`;
    }
  }
  if (template === "tsmom" || template === "sharpe_mom") {
    const lb = params.lookback ?? 30;
    if (end >= lb && closes[end - lb] > 0) {
      const ret = ((price / closes[end - lb]) - 1) * 100;
      return `${lb}d return ${ret >= 0 ? "+" : ""}${ret.toFixed(1)}% (needs >= +${((params.min_return ?? 0.1) * 100).toFixed(0)}%)`;
    }
  }
  const sma50 = sma(closes, end, 50);
  if (sma50 && sma50 > 0) {
    const diff = ((price - sma50) / sma50) * 100;
    return `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}% vs 50d SMA`;
  }
  return "Waiting for daily setup";
}

export function evaluateStrategySignal(
  template: string,
  market: string,
  candles: Candle[] | null | undefined,
  rawParams: string | Record<string, number> | null | undefined,
  btcBlocking: boolean,
): StrategyRadarRow {
  const bypasses = BYPASS_BTC_TEMPLATES.has(template);
  if (!candles || candles.length < 3) {
    return {
      template,
      market,
      signal: "HOLD",
      close: null,
      change30dPct: null,
      triggerHint: "Awaiting daily candle cache",
      blockedByBtc: false,
      bypassesBtcFilter: bypasses,
    };
  }
  const closed = candles.slice(0, -1);
  const closes = closed.map((c) => c.c);
  const end = closes.length - 1;
  const close = closes[end] ?? null;
  const change30dPct =
    end >= 30 && closes[end - 30] > 0
      ? ((close - closes[end - 30]) / closes[end - 30]) * 100
      : null;

  let parsedOverrides: Record<string, number> | null = null;
  if (typeof rawParams === "string") {
    try {
      const j = JSON.parse(rawParams);
      if (j && typeof j === "object" && !Array.isArray(j)) parsedOverrides = j;
    } catch {
      parsedOverrides = null;
    }
  } else if (rawParams && typeof rawParams === "object") {
    parsedOverrides = rawParams;
  }

  let signal: "BUY" | "SELL" | "HOLD" = "HOLD";
  let params: Record<string, number> = {};
  if (template in ENTRY) {
    const tpl = template as BuiltinTemplate;
    params = mergedParams(tpl as SimTemplate, parsedOverrides);
    const exitFn = EXIT_SIGNAL[tpl];
    if (exitFn && exitFn(closed, closes, end, params)) {
      signal = "SELL";
    } else if (ENTRY[tpl](closed, closes, end, params)) {
      signal = "BUY";
    }
  }

  const blockedByBtc = signal === "BUY" && btcBlocking && !bypasses;
  const triggerHint =
    template === "custom"
      ? "Custom rule strategy evaluated on daily close"
      : template === "hf_forecast"
        ? "AI model evaluated inside worker on daily close"
        : blockedByBtc
          ? "Strategy signaled BUY, held back by BTC 100d regime filter"
          : signal === "BUY"
            ? "BUY trigger active on latest closed daily bar"
            : signal === "SELL"
              ? "Exit signal active (closes open long; flat when no position)"
              : describeProximity(template, closed, closes, end, params);

  return {
    template,
    market,
    signal,
    close,
    change30dPct,
    triggerHint,
    blockedByBtc,
    bypassesBtcFilter: bypasses,
  };
}
