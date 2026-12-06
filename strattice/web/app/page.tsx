import type { Metadata } from "next";
import Link from "next/link";
import { FaqList } from "@/components/FaqList";
import { HeroCta } from "@/components/HeroCta";
import { JsonLd } from "@/components/JsonLd";
import { LiveChart } from "@/components/LiveChart";
import { Reveal } from "@/components/Reveal";
import { StrategyDemo } from "@/components/StrategyDemo";
import { StrategyQuiz } from "@/components/StrategyQuiz";
import { Term } from "@/components/Term";
import { STRATEGY_META } from "@/lib/strategies";
import { faqPageSchema, softwareApplicationSchema } from "@/lib/seo";

export const metadata: Metadata = {
  title: { absolute: "Strattice · Auto Crypto Trading" },
  description:
    "Fully automated buying AND selling on your own CoinDCX or Binance account: backtest-proven strategy templates, a visual strategy builder and a paper-trading-first bot. Non-custodial - your keys, your exchange, your money.",
  alternates: { canonical: "/" },
  openGraph: {
    title: "Strattice · Auto Crypto Trading",
    description:
      "Fully automated buying AND selling: backtest-proven strategy templates, a visual strategy builder and a paper-trading-first bot. Non-custodial - your keys, your exchange, your money.",
    url: "/",
  },
};

// The strategy templates that actually ship - shown as a terminal-style ledger.
// The ACTIVE catalog (research/FINDINGS.md v9) in picker order, each on its default
// coin - the pair is INR on CoinDCX and USDT on Binance, so only the coin is shown.
const STRATS: [keyof typeof STRATEGY_META, string][] = [
  ["bb_breakout", "XRP"],
  ["donchian_trend", "BNB"],
  ["vol_expansion", "BNB"],
  ["momentum", "BTC"],
  ["tsmom", "ETH"],
  ["trend_regime", "DOGE"],
  ["supertrend", "BTC"],
  ["macd_trend", "BNB"],
  ["hf_forecast", "BTC"],
];

const NUMBERS: [string, string][] = [
  ["8", "daily templates backtested from 2017 to 2026"],
  ["4", "risk limits checked before every order"],
  ["0.24–1.5%", "round-trip exchange fees, GST, and TDS modeled"],
  ["₹0", "through December · Pro starts 1 Jan 2027"],
];

const STEPS: [string, string][] = [
  ["Connect your exchange", "Add a CoinDCX or Binance key with withdrawals turned off."],
  ["Pick a strategy", "See every simulated buy and sell on real price history first."],
  ["Start in Practice Mode", "Test with virtual money first; switch to live trading only when ready."],
];

// The engine's order path, stage by stage. This mirrors what the code actually
// does - signal, risk gate, executor, exchange - not marketing abstraction.
const PIPELINE: [string, string, string[]][] = [
  [
    "signal",
    "Enabled strategies check each daily candle and log BUY, SELL, or HOLD.",
    [],
  ],
  [
    "risk gate",
    "Any breached limit blocks the trade before an order is sent.",
    ["position size cap", "daily loss limit", "trades-per-day cap", "capital-at-risk ceiling"],
  ],
  [
    "executor",
    "Protective stops and trailing exits override strategy signals when hit.",
    ["hard stop-loss", "trailing stop", "Practice Mode first"],
  ],
  ["your exchange", "Orders fill on your own CoinDCX or Binance account with fees and TDS logged.", []],
];

// One ₹10,000 round trip on an INR pair. These are the numbers most bots
// quietly leave out - GST on fees and TDS on the sell leg.
const COST_ROWS: [string, string, string][] = [
  ["buy", "exchange fee · 0.2%", "20.00"],
  ["buy", "GST on fee · 18%", "3.60"],
  ["sell", "exchange fee · 0.2%", "20.00"],
  ["sell", "GST on fee · 18%", "3.60"],
  ["sell", "TDS · 1%", "100.00"],
];

const FEATURES: [string, string][] = [
  ["8 tested templates", "Trend and breakout systems tested on 2017-2026 Binance and 2021-2026 CoinDCX data."],
  ["Chart previews", "Simulated entries and exits plotted directly on historical candles."],
  ["Custom builder", "Combine your own entry conditions and backtest across four windows."],
  ["Analytics", "Equity curve, drawdown, win rate, and CSV exports in one place."],
  ["24/7 exits", "Hard stop-losses, ATR trailing stops, and a one-click off switch."],
  ["Practice Mode first", "Virtual trades at real market prices before any capital goes live."],
];

const FAQ: [string, string][] = [
  [
    "Do I need trading experience?",
    "No. Templates are ready to run, every technical term has a hover definition, and new bots start in Practice Mode with virtual money.",
  ],
  [
    "How much money do I need to start?",
    "Zero to try it. Practice Mode runs on real prices with virtual money until you choose to turn live trading on.",
  ],
  [
    "Where does my money sit?",
    "In your own CoinDCX or Binance account. API keys stay encrypted with withdrawals turned off, so Strattice can trade but cannot withdraw.",
  ],
  [
    "Can a strategy lose money?",
    "Yes. Markets trend and chop, and every strategy takes losses. Hard stops and daily loss caps limit the damage, and backtests never promise future returns.",
  ],
  [
    "Can I stop the bot anytime?",
    "Yes. Flip the switch on your Account page and new orders stop within a minute. Open trades keep their protective exits until they close.",
  ],
  [
    "How does pricing work?",
    "Everything is free through December 2026. From 1 January 2027, Practice Mode with 2 starter templates and 1 active strategy stays free; Pro (₹199/mo, ₹999/6m, or ₹1,499/yr) unlocks live trading, all 8 templates, the Custom Builder, and unlimited strategies. Early-access accounts get 1 year of Pro free.",
  ],
];

export default function Home() {
  return (
    <div className="space-y-24 -mt-24">
      {/* Rich-result structured data. FAQPage is built from the same FAQ array
          rendered below, so the schema always matches the visible content. */}
      <JsonLd schema={softwareApplicationSchema()} />
      <JsonLd schema={faqPageSchema(FAQ)} />

      {/* Hero - left-aligned, with a strategy ledger as the signature */}
      <section className="rise grid items-center gap-10 pt-12 sm:pt-16 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14 lg:pt-6">
        <div>
          <div className="eyebrow flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-[1px] bg-gain" />
            Non-custodial · CoinDCX + Binance
          </div>
          <h1 className="mt-5 font-display text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl">
            Automated trading on your <span className="text-accent">own</span> account.
          </h1>
          <p className="mt-5 max-w-lg text-lg text-muted">
            Pick a strategy, watch it trade virtual money on real prices, and
            switch to live orders only when you are ready.
          </p>
          <HeroCta />
          <p className="mt-4 font-mono text-[11px] uppercase tracking-wider text-faint">no card · withdrawals off · Practice Mode by default</p>
          <a
            href="#learn"
            className="mt-3 inline-block text-sm text-dim underline decoration-line underline-offset-4 transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            New to trading? Start here ↓
          </a>
        </div>

        {/* Signature: the strategy ledger boots one row at a time, like a terminal */}
        <div id="templates" className="card scroll-mt-20 overflow-hidden">
          <div className="flex items-center justify-between bg-white/[0.03] px-4 py-2.5">
            <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-faint">strategy_templates</span>
            <span className="font-mono text-[11px] text-muted">{STRATS.length} shipped</span>
          </div>
          <ul className="boot">
            {STRATS.map(([name, market]) => (
              <li key={name} className="flex items-center gap-3 px-4 py-2.5 font-mono text-[13px] transition-colors hover:bg-white/[0.03]">
                <span className="text-gain">▸</span>
                <span className="text-fg">{name.replace(/_/g, " ")}</span>
                <span className="ml-auto tnum text-muted">{market}</span>
                <span className="w-[88px] text-right text-[10px] uppercase tracking-wider text-faint">{STRATEGY_META[name].kind}</span>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between bg-white/[0.03] px-4 py-2.5 font-mono text-[11px] text-faint">
            <span className="caret">exits: automatic - stops / ATR trails / regime lines</span>
            <span className="text-accent">+ build your own</span>
          </div>
        </div>
      </section>

      {/* Live tape - real trades streaming in, proof the market data is real */}
      <Reveal>
        <LiveChart />
      </Reveal>

      {/* Newcomer on-ramp: what algorithmic trading actually is, in plain
          English, then an animated demo of one strategy doing its job. */}
      <section id="learn" className="scroll-mt-20">
        <Reveal>
          <h2 className="font-display text-2xl font-semibold tracking-tight">What is algorithmic trading?</h2>
        </Reveal>
        <Reveal stagger>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="card p-5">
              <h3 className="font-display text-base font-semibold tracking-tight text-fg">Written rules</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">
                A <Term k="strategy">strategy</Term> buys when rule X triggers and sells on Y. You can run a <Term k="backtest">backtest</Term> across years of candles first.
              </p>
            </div>
            <div className="card p-5">
              <h3 className="font-display text-base font-semibold tracking-tight text-fg">Runs 24/7</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">
                The bot checks daily candles, waits for a <Term k="signal">signal</Term>, and executes without manual screen watching.
              </p>
            </div>
            <div className="card p-5">
              <h3 className="font-display text-base font-semibold tracking-tight text-fg">Controls built in</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">
                Bots start in <Term k="paper trading">paper trading</Term> with a <Term k="stop-loss">stop-loss</Term> on every order while money stays on your exchange.
              </p>
            </div>
          </div>
        </Reveal>
        <Reveal>
          <div className="mt-6">
            <StrategyDemo />
          </div>
        </Reveal>
      </section>

      {/* Numbers strip - four facts, no adjectives */}
      <Reveal stagger>
        <section aria-label="Key numbers" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {NUMBERS.map(([n, body]) => (
            <div key={body} className="card px-5 py-4">
              <div className="font-mono text-2xl font-semibold tnum tracking-tight text-fg">{n}</div>
              <p className="mt-1 text-xs leading-relaxed text-muted">{body}</p>
            </div>
          ))}
        </section>
      </Reveal>

      {/* How it works - a real three-step sequence, so the numbering earns its place */}
      <section>
        <Reveal>
          <h2 className="eyebrow">How it works</h2>
        </Reveal>
        <Reveal stagger>
          <ol className="mt-5 grid gap-3 sm:grid-cols-3">
            {STEPS.map(([title, body], i) => (
              <li key={title} className="card p-5">
                <span className="font-mono text-sm text-accent">0{i + 1}</span>
                <h3 className="mt-3 font-display text-base font-semibold tracking-tight text-fg">{title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">{body}</p>
              </li>
            ))}
          </ol>
        </Reveal>
      </section>

      {/* How every order executes */}
      <section>
        <Reveal>
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <h2 className="font-display text-2xl font-semibold tracking-tight">
              How every order executes
            </h2>
            <span className="font-mono text-[11px] uppercase tracking-wider text-faint">signal → risk → execute → fill</span>
          </div>
        </Reveal>
        <Reveal stagger>
          <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {PIPELINE.map(([title, body, checks], i) => (
              <li key={title} className="card relative p-5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-accent">{title}</span>
                  {i < PIPELINE.length - 1 && (
                    <span aria-hidden="true" className="font-mono text-sm text-faint">
                      →
                    </span>
                  )}
                </div>
                <p className="mt-2.5 text-sm leading-relaxed text-muted">{body}</p>
                {checks.length > 0 && (
                  <ul className="mt-3 space-y-1 rounded-lg bg-inset/70 p-3">
                    {checks.map((c) => (
                      <li key={c} className="flex items-center gap-2 font-mono text-[11px] text-dim">
                        <span className="h-1 w-1 shrink-0 bg-faint" />
                        {c}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </Reveal>
      </section>

      {/* Costs */}
      <section id="costs" className="scroll-mt-20 grid items-start gap-10 lg:grid-cols-[1fr_0.9fr]">
        <Reveal>
          <h2 className="font-display text-2xl font-semibold tracking-tight">
            Costs, modeled upfront
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
            Every INR round trip pays exchange fees, GST, and 1% TDS on the sell leg (~1.47% total). Binance costs ~0.24% round trip with no TDS withheld. Every chart and simulation deducts the costs for whichever exchange you connect.
          </p>
        </Reveal>
        <Reveal>
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between bg-white/[0.03] px-4 py-2.5">
              <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-faint">round_trip · ₹10,000</span>
              <span className="font-mono text-[11px] text-muted">INR pair</span>
            </div>
            <table className="w-full font-mono text-[13px]">
              <tbody>
                {COST_ROWS.map(([leg, what, amt], i) => (
                  <tr key={i} className="odd:bg-white/[0.015]">
                    <td className="w-14 px-4 py-2.5 text-[10px] uppercase tracking-wider text-faint">{leg}</td>
                    <td className="py-2.5 pr-4 text-muted">{what}</td>
                    <td className="tnum py-2.5 pr-4 text-right text-dim">₹{amt}</td>
                  </tr>
                ))}
                <tr className="bg-loss/[0.06]">
                  <td className="px-4 py-3 text-[10px] uppercase tracking-wider text-faint">total</td>
                  <td className="py-3 pr-4 font-medium text-fg">friction paid</td>
                  <td className="tnum py-3 pr-4 text-right font-semibold text-loss">₹147.20</td>
                </tr>
              </tbody>
            </table>
            {/* Where the ₹147.20 goes - TDS dominates. Labels carry identity;
                red carries the story. */}
            <div className="px-4 pb-4 pt-1">
              <div
                className="flex h-2.5 gap-[2px] overflow-hidden rounded-[2px]"
                role="img"
                aria-label="Friction split of ₹147.20: exchange fees ₹40, GST ₹7.20, TDS ₹100"
              >
                <div className="bg-muted" style={{ width: "27.2%" }} />
                <div className="bg-faint" style={{ width: "4.9%" }} />
                <div className="bg-loss" style={{ width: "67.9%" }} />
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] uppercase tracking-wider text-faint">
                <span className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="h-1.5 w-1.5 bg-muted" />
                  fees ₹40.00
                </span>
                <span className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="h-1.5 w-1.5 bg-faint" />
                  gst ₹7.20
                </span>
                <span className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="h-1.5 w-1.5 bg-loss" />
                  tds ₹100.00
                </span>
              </div>
            </div>
            <div className="bg-white/[0.03] px-4 py-2.5 font-mono text-[11px] text-faint">
              ≈ 1.47% of notional. simulations here start from this number, not from zero.
            </div>
          </div>
        </Reveal>
      </section>

      {/* Features */}
      <section id="features" className="scroll-mt-20">
        <Reveal>
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <h2 className="font-display text-2xl font-semibold tracking-tight">
              What is included
            </h2>
            <span className="rounded-sm bg-gain/10 px-3 py-1 font-mono text-xs uppercase tracking-wider text-gain">
              Free through Dec 2026
            </span>
          </div>
        </Reveal>
        <Reveal stagger>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(([title, body]) => (
              <div key={title} className="card p-5">
                <h3 className="flex items-center gap-2.5 font-display text-base font-semibold tracking-tight text-fg">
                  <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 bg-accent" />
                  {title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">{body}</p>
              </div>
            ))}
          </div>
        </Reveal>
      </section>

      <section id="pricing" className="scroll-mt-20">
        <Reveal>
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <h2 className="font-display text-2xl font-semibold tracking-tight">
              Pricing starting 1 January 2027
            </h2>
            <span className="rounded-sm bg-accent/10 px-3 py-1 font-mono text-xs uppercase tracking-wider text-accent">
              Early access · 1 yr Pro free
            </span>
          </div>
        </Reveal>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="card p-6">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="font-display text-xl font-semibold text-fg">
                Free
              </h3>
              <span className="font-mono text-lg font-semibold text-fg">
                ₹0 <span className="text-xs font-normal text-muted">/ forever</span>
              </span>
            </div>
            <ul className="mt-4 space-y-2 text-sm text-dim">
              <li>• Practice Mode on live market prices</li>
              <li>• 2 starter templates (Bollinger Breakout &amp; Donchian Trend)</li>
              <li>• 1 active strategy at a time</li>
              <li>• Dashboard charts &amp; CSV export</li>
            </ul>
          </div>

          <div className="card border-accent/40 p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="font-display text-xl font-semibold text-fg">
                  Pro
                </h3>
                <span className="rounded-sm bg-accent/15 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-accent">
                  ₹999 / 6m · ₹1,499 / yr
                </span>
              </div>
              <span className="font-mono text-lg font-semibold text-accent">
                ₹199 <span className="text-xs font-normal text-muted">/ mo</span>
              </span>
            </div>
            <ul className="mt-4 space-y-2 text-sm text-fg">
              <li>• Live orders on CoinDCX &amp; Binance</li>
              <li>• All 8 strategy templates</li>
              <li>• Custom Strategy Builder</li>
              <li>• Unlimited active strategies</li>
            </ul>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Link
                href="/billing"
                className="inline-flex rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hi"
              >
                View Pro plans
              </Link>
              <span className="text-xs text-muted">
                Free until 31 Dec 2026
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Strategy quiz */}
      <section id="quiz" className="scroll-mt-20">
        <Reveal>
          <div className="mb-5">
            <h2 className="font-display text-2xl font-semibold tracking-tight">Find a starting strategy</h2>
          </div>
        </Reveal>
        <Reveal>
          <StrategyQuiz />
        </Reveal>
      </section>

      {/* FAQ */}
      <section id="faq" className="scroll-mt-20 grid gap-10 lg:grid-cols-[0.8fr_1.2fr]">
        <Reveal>
          <h2 className="font-display text-2xl font-semibold tracking-tight">Common questions</h2>
        </Reveal>
        <Reveal>
          <FaqList items={FAQ} />
        </Reveal>
      </section>

      {/* Final CTA */}
      <Reveal className="!mt-12">
        <section className="card relative overflow-hidden px-6 py-12 text-center sm:px-10">
          <div className="relative">
            <h2 className="mx-auto max-w-xl font-display text-3xl font-bold leading-tight tracking-tight">
              Try a strategy with virtual money first.
            </h2>
            <div className="flex justify-center">
              <HeroCta />
            </div>
          </div>
        </section>
      </Reveal>
    </div>
  );
}
