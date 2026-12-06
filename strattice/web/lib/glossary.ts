// Structured glossary of crypto, technical indicator, strategy, and risk terms.
// Used by <Term> (hover popover + deep link), <GlossaryText> (auto-linked prose),
// and the interactive learning section at /strategies#learn.
import type { Template } from "./entitlements";

export type GlossaryCategory = "basics" | "indicators" | "strategy" | "risk";

export const GLOSSARY_CATEGORY_LABELS: Record<GlossaryCategory, string> = {
  basics: "Crypto basics",
  indicators: "Indicators",
  strategy: "Strategy mechanics",
  risk: "Risk & performance",
};

export interface GlossaryEntry {
  key: string;
  slug: string;
  term: string;
  category: GlossaryCategory;
  summary: string;
  example: string;
  aliases: string[];
  relatedTemplate?: Template;
}

export const GLOSSARY_ENTRIES = [
  // ---- Strategy mechanics (includes original GLOSSARY keys) ----
  {
    key: "strategy",
    slug: "strategy",
    term: "Strategy",
    category: "strategy",
    summary:
      "A written rulebook the bot follows on every candle: buy when rule X is met, sell when rule Y is met, with no guessing.",
    example:
      "Buy BTC when it closes above its 20-day upper Bollinger band, and sell when it closes back under the 20-day middle average.",
    aliases: ["strategy", "strategies"],
  },
  {
    key: "backtest",
    slug: "backtest",
    term: "Backtest",
    category: "strategy",
    summary:
      "A simulation of a strategy across past market candles to measure return, win rate, and drawdown before trading live money.",
    example:
      "Strattice simulates each template across 90 days, 180 days, 1 year, and full multi-year exchange history with fees included.",
    aliases: ["backtest", "backtests", "backtested", "backtesting"],
  },
  {
    key: "paper trading",
    slug: "paper-trading",
    term: "Paper trading (Practice Mode)",
    category: "strategy",
    summary:
      "Live execution using virtual money on real exchange prices so you can watch how strategies behave without risking capital.",
    example:
      "New Strattice accounts start in Practice Mode with virtual capital (Rs 1,000 paper base on CoinDCX or $100 on Binance).",
    aliases: ["paper trading", "practice mode"],
  },
  {
    key: "signal",
    slug: "signal",
    term: "Signal",
    category: "strategy",
    summary:
      "The exact bar where a strategy condition flips to true and tells the engine to buy or sell.",
    example:
      "When the 12-day EMA crosses above the 26-day EMA with MACD above zero, the strategy emits a BUY signal.",
    aliases: ["signal", "signals"],
  },
  {
    key: "breakout",
    slug: "breakout",
    term: "Breakout",
    category: "strategy",
    summary:
      "Price pushing above a recent ceiling or channel, suggesting buyers have overwhelmed sellers and a trend may start.",
    example:
      "Donchian Trend enters on a 20-day breakout whenever today's close beats the highest price of the prior 20 days.",
    aliases: ["breakout", "breakouts"],
    relatedTemplate: "donchian_trend",
  },
  {
    key: "mean reversion",
    slug: "mean-reversion",
    term: "Mean reversion",
    category: "strategy",
    summary:
      "A trading idea that sharp dips or spikes eventually snap back toward an average price rather than continuing in one direction.",
    example:
      "Buying short-term oversold dips in a range-bound coin and selling when price returns to its 20-day average.",
    aliases: ["mean reversion", "mean-reversion"],
  },
  {
    key: "regime filter",
    slug: "regime-filter",
    term: "Regime filter",
    category: "strategy",
    summary:
      "A broad trend check that stops a strategy from opening new long trades while the overall market is in a downtrend.",
    example:
      "Many Strattice templates require price to sit above its 50-day or 200-day moving average before allowing a buy.",
    aliases: ["regime filter", "regime"],
  },

  // ---- Risk & performance ----
  {
    key: "drawdown",
    slug: "drawdown",
    term: "Drawdown",
    category: "risk",
    summary:
      "How far your balance drops from its highest peak before recovering. A -10% drawdown means you are 10% below your best equity.",
    example:
      "If your account reaches Rs 12,000, dips to Rs 10,800, and later climbs back, the maximum drawdown in that stretch is -10%.",
    aliases: ["drawdown", "drawdowns"],
  },
  {
    key: "stop-loss",
    slug: "stop-loss",
    term: "Stop-loss",
    category: "risk",
    summary:
      "An automatic exit price below entry that closes a losing trade early to cap the worst loss on any single trade.",
    example:
      "With a 7% hard stop-loss, a position bought at Rs 1,000 sells automatically if price falls to Rs 930.",
    aliases: ["stop-loss", "stop loss", "hard stop"],
  },
  {
    key: "trailing stop",
    slug: "trailing-stop",
    term: "Trailing stop",
    category: "risk",
    summary:
      "A stop-loss level that ratchets upward as price climbs and locks in part of the gain when a trend finally reverses.",
    example:
      "An ATR chandelier trail keeps the exit line 3.5 x ATR(14) below the highest close reached since entry.",
    aliases: ["trailing stop", "chandelier trail"],
  },
  {
    key: "take-profit",
    slug: "take-profit",
    term: "Take-profit",
    category: "risk",
    summary:
      "A preset price above entry that automatically closes a winning trade once a target gain is reached.",
    example:
      "Setting a +15% take-profit locks in gains automatically without waiting for manual execution.",
    aliases: ["take-profit", "take profit"],
  },
  {
    key: "win rate",
    slug: "win-rate",
    term: "Win rate",
    category: "risk",
    summary:
      "The percentage of closed trades that ended in a profit. Trend followers often profit with a 35% to 45% win rate because winners are much larger than losers.",
    example:
      "Closing 4 winners of +25% and 6 losers of -5% gives a 40% win rate while still earning +70% gross across those 10 trades.",
    aliases: ["win rate"],
  },
  {
    key: "profit factor",
    slug: "profit-factor",
    term: "Profit factor",
    category: "risk",
    summary:
      "Gross profit from winning trades divided by gross loss from losing trades. Anything above 1.0 means total gains exceed total losses.",
    example:
      "Making Rs 3,000 on winners and losing Rs 1,500 on losers produces a profit factor of 2.0.",
    aliases: ["profit factor"],
  },
  {
    key: "equity",
    slug: "equity",
    term: "Equity",
    category: "risk",
    summary:
      "Your total account value at a point in time: starting capital plus realized profits or losses plus open unrealized gains.",
    example:
      "Checking your equity curve shows whether a strategy grows steadily or suffers deep swings along the way.",
    aliases: ["equity", "equity curve"],
  },

  // ---- Indicators ----
  {
    key: "moving average",
    slug: "moving-average",
    term: "Moving average",
    category: "indicators",
    summary:
      "A rolling average of recent candle closing prices that smooths daily noise so the underlying direction is easier to read.",
    example:
      "A rising 50-day moving average shows an intermediate uptrend even when individual daily candles swing up and down.",
    aliases: ["moving average", "moving averages"],
    relatedTemplate: "macd_trend",
  },
  {
    key: "sma",
    slug: "sma",
    term: "SMA (Simple Moving Average)",
    category: "indicators",
    summary:
      "The equal-weighted mean of the last N closing prices. Often used to filter trends or form Bollinger band midlines.",
    example:
      "SMA(20) adds the last 20 daily closes and divides by 20; every day carries the exact same weight.",
    aliases: ["SMA", "20-day SMA", "50-day SMA", "200-day SMA"],
  },
  {
    key: "ema",
    slug: "ema",
    term: "EMA (Exponential Moving Average)",
    category: "indicators",
    summary:
      "A moving average that places higher weight on recent candles so it turns faster than an SMA when price shifts.",
    example:
      "MACD compares a fast 12-day EMA against a slower 26-day EMA to spot shifts in trend momentum.",
    aliases: ["EMA", "EMA12", "EMA26", "exponential average"],
    relatedTemplate: "macd_trend",
  },
  {
    key: "rsi",
    slug: "rsi",
    term: "RSI (Relative Strength Index)",
    category: "indicators",
    summary:
      "A 0 to 100 momentum gauge comparing recent up days against recent down days over 14 candles by default.",
    example:
      "An RSI above 60 shows strong buying pressure, while readings below 35 appear during sharp sell-offs.",
    aliases: ["RSI"],
  },
  {
    key: "macd",
    slug: "macd",
    term: "MACD",
    category: "indicators",
    summary:
      "The gap between a fast 12-period EMA and a slow 26-period EMA, smoothed with a 9-period signal line to track trend acceleration.",
    example:
      "MACD Continuation waits for the MACD line to cross above its signal line while already above zero.",
    aliases: ["MACD"],
    relatedTemplate: "macd_trend",
  },
  {
    key: "bollinger bands",
    slug: "bollinger-bands",
    term: "Bollinger Bands",
    category: "indicators",
    summary:
      "An upper and lower envelope plotted two standard deviations around a 20-day SMA that automatically widens in volatile markets and narrows in calm ones.",
    example:
      "Bollinger Breakout buys when price closes above the upper band and rides the trend until price falls below the middle SMA.",
    aliases: [
      "Bollinger band",
      "Bollinger bands",
      "Bollinger",
      "upper band",
      "middle band",
    ],
    relatedTemplate: "bb_breakout",
  },
  {
    key: "donchian channel",
    slug: "donchian-channel",
    term: "Donchian Channel",
    category: "indicators",
    summary:
      "The highest high and lowest low across the previous N candles, showing clear price breakout and breakdown boundaries without oscillators.",
    example:
      "A 20/10 Donchian Channel system enters when price breaks above the 20-day high and exits below the 10-day low.",
    aliases: ["Donchian channel", "Donchian"],
    relatedTemplate: "donchian_trend",
  },
  {
    key: "volatility",
    slug: "volatility",
    term: "Volatility",
    category: "indicators",
    summary:
      "How wide prices swing up and down over a period. High volatility means larger daily percentage moves and wider stop distances.",
    example:
      "Altcoins like DOGE or SOL have higher daily volatility than BTC, so positions need room to breathe without getting stopped out on noise.",
    aliases: ["volatility", "volatile", "realized vol"],
  },
  {
    key: "atr",
    slug: "atr",
    term: "ATR (Average True Range)",
    category: "indicators",
    summary:
      "A measure of average daily price range over the past 14 candles, including overnight gaps, used to size trailing stops to each coin's noise.",
    example:
      "If BTC has an ATR(14) of Rs 2,00,000, a 3.5 x ATR trailing stop leaves Rs 7,00,000 below the peak before closing.",
    aliases: ["ATR", "ATR(14)"],
  },
  {
    key: "supertrend",
    slug: "supertrend",
    term: "SuperTrend",
    category: "indicators",
    summary:
      "A single trend-following line built from price and ATR that stays below price during uptrends and flips above price when support breaks.",
    example:
      "SuperTrend turns bullish once closing price breaks above the ATR-adjusted upper band and stays bullish until the lower band fails.",
    aliases: ["SuperTrend", "Supertrend"],
    relatedTemplate: "supertrend",
  },

  // ---- Crypto & exchange basics ----
  {
    key: "spot trading",
    slug: "spot-trading",
    term: "Spot trading",
    category: "basics",
    summary:
      "Buying and holding the actual cryptocurrency in your exchange account without leverage or liquidation risk.",
    example:
      "Strattice trades spot pairs on CoinDCX (INR) and Binance (USDT), so a market dip never triggers a margin liquidation.",
    aliases: ["spot trading", "spot pairs", "spot"],
  },
  {
    key: "candlestick",
    slug: "candlestick",
    term: "Candlestick (1D bar)",
    category: "basics",
    summary:
      "One bar summarizing the open, high, low, and close price of an asset during a chosen time window.",
    example:
      "Strattice engines run on daily (1D) candlesticks so short intraday spikes do not trigger false entries.",
    aliases: ["candlestick", "candlesticks", "candle", "candles"],
  },
  {
    key: "slippage",
    slug: "slippage",
    term: "Slippage",
    category: "basics",
    summary:
      "The small gap between the quoted price when an order triggers and the actual fill price in fast or thin markets.",
    example:
      "Strattice models round-trip fees and real exchange slippage in every simulation so backtests match live fills closely.",
    aliases: ["slippage"],
  },
  {
    key: "spread",
    slug: "spread",
    term: "Bid-ask spread",
    category: "basics",
    summary:
      "The difference between the highest buyer bid and lowest seller ask on an exchange order book at any instant.",
    example:
      "Major coins like BTC and ETH have tight spreads, while smaller coins carry wider spreads that eat into frequent trading.",
    aliases: ["spread", "spreads", "liquidity"],
  },
  {
    key: "API key",
    slug: "api-key",
    term: "API key",
    category: "basics",
    summary:
      "A permissioned token generated on CoinDCX or Binance that lets Strattice read balances and submit spot orders without withdrawal rights.",
    example:
      "Keep withdrawals disabled when creating your exchange API key; Strattice encrypts keys at rest and never holds your funds.",
    aliases: ["API key", "API keys"],
  },
  {
    key: "TDS",
    slug: "tds",
    term: "TDS (1% 194S)",
    category: "basics",
    summary:
      "India's 1% Tax Deducted at Source withheld automatically on crypto sell orders on registered Indian exchanges like CoinDCX.",
    example:
      "TDS is an advance tax credit you claim when filing your return, and Strattice tracks it separately from strategy P&L.",
    aliases: ["TDS"],
  },
] as const satisfies readonly GlossaryEntry[];

export type GlossaryKey = (typeof GLOSSARY_ENTRIES)[number]["key"];

export const GLOSSARY = Object.fromEntries(
  GLOSSARY_ENTRIES.map((e) => [e.key, e.summary]),
) as Record<GlossaryKey, string>;

export const GLOSSARY_BY_KEY = Object.fromEntries(
  GLOSSARY_ENTRIES.map((e) => [e.key, e]),
) as unknown as Record<GlossaryKey, GlossaryEntry>;

export function glossarySlug(key: GlossaryKey): string {
  return GLOSSARY_BY_KEY[key].slug;
}

// Build longest-alias-first matchers once so phrases like "Bollinger band" win
// over single words and "SMA" never matches inside "smart".
const ALIAS_ITEMS: { alias: string; lower: string; key: GlossaryKey }[] = [];
for (const entry of GLOSSARY_ENTRIES) {
  for (const alias of entry.aliases) {
    ALIAS_ITEMS.push({ alias, lower: alias.toLowerCase(), key: entry.key });
  }
}
ALIAS_ITEMS.sort((a, b) => b.alias.length - a.alias.length);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MATCH_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])(${ALIAS_ITEMS.map((item) => escapeRegex(item.alias)).join("|")})(?![A-Za-z0-9])`,
  "gi",
);

const ALIAS_LOOKUP = new Map<string, GlossaryKey>(
  ALIAS_ITEMS.map((item) => [item.lower, item.key]),
);

export type GlossarySegment = string | { key: GlossaryKey; text: string };

/** Splits a plain-text paragraph into strings and matched glossary term spans,
 *  linking each distinct concept at most once per paragraph so prose stays clean. */
export function findGlossarySegments(text: string): GlossarySegment[] {
  if (!text) return [];
  const seen = new Set<GlossaryKey>();
  const out: GlossarySegment[] = [];
  let cursor = 0;

  for (const m of text.matchAll(MATCH_PATTERN)) {
    const start = m.index ?? 0;
    const raw = m[0];
    const key = ALIAS_LOOKUP.get(raw.toLowerCase());
    if (!key || seen.has(key)) continue;

    // Require uppercase match for short all-caps acronyms (SMA, EMA, RSI, MACD, ATR, TDS)
    if (/^(SMA|EMA|RSI|MACD|ATR|TDS)$/.test(raw.toUpperCase()) && raw !== raw.toUpperCase()) {
      continue;
    }

    if (start > cursor) {
      out.push(text.slice(cursor, start));
    }
    seen.add(key);
    out.push({ key, text: raw });
    cursor = start + raw.length;
  }

  if (cursor < text.length) {
    out.push(text.slice(cursor));
  }
  return out.length ? out : [text];
}
