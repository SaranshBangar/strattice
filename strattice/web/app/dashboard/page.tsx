import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Dashboard",
};
import * as q from "@/lib/queries";
import { GraphStatCard } from "@/components/GraphStatCard";
import { Metric } from "@/components/Metric";
import { InfoHint } from "@/components/InfoHint";
import { DataTable, type Cell } from "@/components/DataTable";
import { TradesTable, type Trade } from "@/components/TradesTable";
import { PositionsTable, type Position } from "@/components/PositionsTable";
import { QuickStartButton } from "@/components/QuickStartButton";
import { StatWindowMenu } from "@/components/StatWindowMenu";
import { WinRateDonut } from "@/components/charts";
import { strategyLabel, templateFromEngineName } from "@/lib/strategies";
import { marketLabel } from "@/lib/coins";
import { CoinLogo } from "@/components/CoinLogo";
import { money, shortTs, tsMs, xFractions } from "@/lib/dashboard-format";
import { EXCHANGE_META } from "@/lib/exchanges";
import { statWindow, windowSinceISO } from "@/lib/stat-window";
import { bindReferralCookieIfPresent } from "@/lib/referral-cookie";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");

  const fy = q.financialYear();
  // 2 batched D1 round trips total for the entire dashboard.
  const {
    prefs,
    bot,
    equity,
    positions,
    trades,
    breakdown,
    stats,
    strategies,
    creds,
    tax,
  } = await q.getDashboardInitial(user.id, fy);
  const win = statWindow(prefs.statWindow);
  const sinceISO = windowSinceISO(win.hours);
  const [{ series, daily }] = await Promise.all([
    q.getDashboardSeries(user.id, sinceISO, win.days),
    bindReferralCookieIfPresent({ id: user.id, email: user.email }),
  ]);
  const trendCaption =
    win.key === "all" ? "All-time trends" : `Trends · last ${win.label}`;
  // Book figures are in the linked exchange's quote currency (INR on CoinDCX, USDT on
  // Binance); `inr` keeps its call sites but formats in whichever book this is.
  const exMeta = EXCHANGE_META[creds.exchange];
  const quote = exMeta.quote;
  const inr = (n: number) => money(n, quote);

  const hbAge = bot.last_heartbeat
    ? Date.now() / 1000 - bot.last_heartbeat
    : null;
  const healthy = hbAge !== null && hbAge < 660;
  const tradeRows = trades as unknown as Trade[];
  const equityVals = series.map((s) => s.equity);

  // Bot status drives the page title's colour (the Bot stat card is gone).
  const botStatus = !bot.active ? "off" : healthy ? "running" : "stalled";
  const titleTone =
    botStatus === "running"
      ? "text-gain"
      : botStatus === "stalled"
        ? "text-warn"
        : "text-fg";
  const statusDot =
    botStatus === "running"
      ? "bg-gain"
      : botStatus === "stalled"
        ? "bg-warn"
        : "bg-faint";
  const statusText =
    botStatus === "running"
      ? `Bot running${bot.live ? " · Real Money" : " · Practice Mode"}`
      : botStatus === "stalled"
        ? "Bot paused (reconnecting)"
        : "Bot off";

  // Sparkline inputs for the three stat cards. Points are positioned by real elapsed time
  // (xFractions) so the horizontal gaps stay consistent even though poll snapshots and
  // trading days arrive at irregular intervals.
  const seriesLabels = series.map((s) => shortTs(s.ts));
  const seriesXs = xFractions(series.map((s) => tsMs(s.ts)));
  const unrealizedVals = series.map((s) => s.unrealized_pnl);
  // Net P&L trend = running total of daily realized P&L (the old daily bars folded into
  // this card's sparkline instead of a chart of their own).
  let netAcc = 0;
  const netVals = daily.map((d) => (netAcc += d.pnl));
  const netLabels = daily.map((d) => d.day.slice(5));
  const netXs = xFractions(daily.map((d) => tsMs(`${d.day} 00:00:00`)));

  // Real money and paper money never share a headline: live P&L leads once live
  // trades exist; until then the card says plainly that everything is simulated.
  const hasLive = stats.liveTrades > 0;

  // Onboarding: Practice Mode starts in 1 click; exchange keys are optional until Live Mode.
  const setupSteps: {
    done: boolean;
    label: string;
    hint: string;
    href: string;
  }[] = [
    {
      done: strategies.length > 0,
      label: "Pick a strategy",
      hint: "Preview how it performed on past prices first.",
      href: "/strategies",
    },
    {
      done: !!bot.active,
      label: "Turn your bot on",
      hint: "Starts in Practice Mode immediately, even without API keys.",
      href: "/account",
    },
    {
      done: creds.linked,
      label: "Connect your CoinDCX or Binance account (for live trading)",
      hint: "Trading on, withdrawals off. Encrypted safely.",
      href: "/account",
    },
  ];
  const setupDone = setupSteps.filter((s) => s.done).length;
  const showSetup = setupDone < setupSteps.length;
  // Equity snapshots are written by the supervisor in UTC ("YYYY-MM-DD HH:MM:SS").
  const equityAsOf = equity
    ? new Date(
        equity.ts.replace(" ", "T") +
          (/[Z+]/.test(equity.ts.slice(10)) ? "" : "Z"),
      ).toLocaleTimeString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
      }) + " IST"
    : null;
  const heartbeat = bot.last_heartbeat
    ? new Date(bot.last_heartbeat * 1000).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1
            className={[
              "flex items-center gap-2.5 font-display text-2xl font-semibold tracking-tight transition-colors",
              titleTone,
            ].join(" ")}
            title={statusText}
          >
            <span
              className={[
                "h-2 w-2 shrink-0 rounded-full",
                statusDot,
                botStatus === "running" ? "animate-pulse" : "",
              ].join(" ")}
              aria-hidden="true"
            />
            Dashboard
            <span className="sr-only"> ({statusText})</span>
          </h1>
          <p className="mt-0.5 font-mono text-[11px] text-faint">
            {heartbeat
              ? `Bot last updated ${heartbeat} IST`
              : "Waiting for bot to start (takes ~1 minute)"}
          </p>
          {!hasLive && (
            <span className="mt-1.5 inline-block rounded-sm bg-gain/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-gain">
              practice mode (no real money at risk)
            </span>
          )}
        </div>
      </div>

      {showSetup && (
        <section className="overflow-hidden card">
          <div className="flex items-center justify-between bg-white/[0.03] px-4 py-2.5">
            <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-faint">
              setup
            </span>
            <span className="font-mono text-[11px] tabular-nums text-muted">
              {setupDone} / {setupSteps.length} done
            </span>
          </div>
          <ol>
            {setupSteps.map((s, i) => (
              <li key={s.label}>
                <Link
                  href={s.href}
                  className="flex items-center gap-3.5 px-4 py-3 transition-colors hover:bg-inset/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                >
                  {s.done ? (
                    <span className="grid h-5 w-5 shrink-0 place-items-center rounded-sm bg-gain/15 text-gain">
                      <svg
                        viewBox="0 0 20 20"
                        className="h-3 w-3"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="m5 10.5 3 3 7-7"
                        />
                      </svg>
                    </span>
                  ) : (
                    <span className="grid h-5 w-5 shrink-0 place-items-center rounded-sm bg-white/5 font-mono text-[10px] text-faint">
                      {i + 1}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div
                      className={[
                        "text-sm font-medium",
                        s.done
                          ? "text-muted line-through decoration-line"
                          : "text-fg",
                      ].join(" ")}
                    >
                      {s.label}
                    </div>
                    {!s.done && (
                      <div className="mt-0.5 text-xs text-muted">{s.hint}</div>
                    )}
                  </div>
                  {!s.done && (
                    <span
                      aria-hidden="true"
                      className="font-mono text-sm text-faint"
                    >
                      →
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ol>
          {!bot.active && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-accent/5 px-4 py-3">
              <span className="text-xs text-dim">
                {creds.linked
                  ? "Exchange connected! Launch your Practice Mode bot right here:"
                  : "Launch your Practice Mode bot in 1 click without linking exchange keys:"}
              </span>
              <QuickStartButton hasStrategies={strategies.length > 0} />
            </div>
          )}
        </section>
      )}

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-faint">
            {trendCaption}
          </span>
          <StatWindowMenu initial={win.key} />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {/* Cash-basis: paper base (₹1,000 / $100) + realized P&L, minus whatever's currently
            deployed in open positions (at cost) - a book figure, not the exchange balance. */}
          <GraphStatCard
            quote={quote}
            label={hasLive ? "Available balance" : "Practice balance"}
            value={equity ? inr(equity.equity) : "-"}
            sub={
              equity ? `Practice cash · as of ${equityAsOf}` : "No snapshot yet"
            }
            hint="Practice cash left after money currently deployed in open trades - not your exchange wallet balance. Add Unrealized P&L to see your full net worth."
            data={equityVals}
            labels={seriesLabels}
            xs={seriesXs}
          />
          <GraphStatCard
            quote={quote}
            label="Unrealized P&L"
            value={equity ? inr(equity.unrealized_pnl) : "-"}
            sub="Live profit & loss on open trades"
            hint="Paper gain or loss on positions that are still open, marked to the current price. Becomes realized P&L once the position closes."
            tone={
              equity && equity.unrealized_pnl < 0
                ? "bad"
                : equity && equity.unrealized_pnl > 0
                  ? "good"
                  : "default"
            }
            data={unrealizedVals}
            labels={seriesLabels}
            xs={seriesXs}
          />
          <GraphStatCard
            quote={quote}
            label={hasLive ? "Net P&L (real money)" : "Net P&L (practice)"}
            value={inr(hasLive ? stats.livePnl : stats.paperPnl)}
            sub={
              hasLive
                ? `${stats.liveTrades} real-money ${stats.liveTrades === 1 ? "trade" : "trades"} · practice ${inr(stats.paperPnl)}`
                : `${stats.paperTrades} practice ${stats.paperTrades === 1 ? "trade" : "trades"} · no real-money trades yet`
            }
            hint="Running total of realized profit or loss from closed trades, after all fees. The line is the day-by-day cumulative."
            tone={
              (hasLive ? stats.livePnl : stats.paperPnl) < 0
                ? "bad"
                : (hasLive ? stats.livePnl : stats.paperPnl) > 0
                  ? "good"
                  : "default"
            }
            data={netVals}
            labels={netLabels}
            xs={netXs}
          />
        </div>
      </div>

      {bot.last_error &&
        (/API keys look invalid|re-save in Account|credential|unreadable/i.test(
          bot.last_error,
        ) ? (
          <p className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn">
            <span>{bot.last_error}</span>
            <Link
              href="/account"
              className="font-medium underline underline-offset-2 hover:text-warn"
            >
              Open Account →
            </Link>
          </p>
        ) : (
          <p className="rounded-lg border border-loss/40 bg-loss/10 px-3 py-2 text-sm text-loss">
            Engine error: {bot.last_error}
          </p>
        ))}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[320px_1fr]">
        <section className="card">
          <div className="flex items-center gap-1.5 px-4 py-3">
            <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
              Win / loss · closed sells
            </h3>
            <InfoHint text="Of every trade the bot closed, how many made money. High isn't everything: a few big wins can beat many small ones." />
          </div>
          <div className="grid place-items-center p-6">
            <WinRateDonut wins={stats.wins} losses={stats.losses} />
          </div>
        </section>

        <DataTable
          compact
          title="By strategy"
          head={["Strategy", "Market", "Status", "Trades", "Win%", "P&L"]}
          align={["left", "left", "left", "right", "right", "right"]}
          rows={breakdown.map((b): Cell[] => {
            const dec = b.wins + b.losses;
            const tplKey = templateFromEngineName(b.strategy);
            // Cross-reference against live strategy rows (supports both legacy `<tpl>_<idx>`
            // and immutable `<tpl>_<uuid12>` engine names, falling back to template + market).
            const live =
              strategies.find(
                (s) =>
                  b.strategy.endsWith(
                    `_${s.id.replace(/-/g, "").slice(0, 12)}`,
                  ) && s.market === b.market,
              ) ??
              strategies.find(
                (s) => s.template === tplKey && s.market === b.market,
              );
            const statusLabel = !live
              ? "removed"
              : live.enabled
                ? "enabled"
                : "disabled";
            const statusDot = !live
              ? "bg-faint"
              : live.enabled
                ? "bg-gain"
                : "bg-loss/60";
            return [
              {
                v: (
                  <Link
                    href={`/dashboard?strategy=${encodeURIComponent(b.strategy)}#trades`}
                    className="underline-offset-2 hover:text-fg hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                    title="Jump to this strategy's trades"
                  >
                    {strategyLabel(b.strategy)}
                  </Link>
                ),
              },
              {
                v: (
                  <span className="inline-flex items-center gap-1.5">
                    <CoinLogo market={b.market} size={14} />
                    {marketLabel(b.market)}
                  </span>
                ),
                tone: "muted",
              },
              {
                v: (
                  <span className="inline-flex items-center gap-1.5 text-xs">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-[1px] ${statusDot}`}
                      aria-hidden="true"
                    />
                    {statusLabel}
                  </span>
                ),
                tone: "muted",
              },
              { v: b.trades, align: "right" },
              {
                v: dec ? `${Math.round((b.wins / dec) * 100)}%` : "-",
                align: "right",
                tone: "muted",
              },
              {
                v: `${b.pnl > 0 ? "+" : ""}${inr(b.pnl)}`,
                align: "right",
                tone: b.pnl < 0 ? "bad" : b.pnl > 0 ? "good" : "muted",
              },
            ];
          })}
          empty="No closed trades yet."
        />
      </div>

      <PositionsTable positions={positions as unknown as Position[]} />

      <Suspense
        fallback={
          <div className="card p-6 text-sm text-muted">
            Loading trade history...
          </div>
        }
      >
        <TradesTable trades={tradeRows} />
      </Suspense>

      {/* Tax ledger - hidden until there is at least one live sell. */}
      {tax.sells + (tax.usdt?.sells ?? 0) > 0 && (
      <section className="card">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
            Tax · {fy.label}{" "}
            <span className="font-mono text-[11px] font-normal text-faint">
              India VDA
            </span>
          </h3>
          <a
            href="/api/tax-report"
            className="rounded-md bg-white/5 px-2.5 py-1.5 text-xs font-medium text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Download sell ledger (CSV)
          </a>
        </div>
        <>
            {tax.sells > 0 && (
              <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4 lg:grid-cols-5">
                <Metric label="INR live sells" value={String(tax.sells)} />
                <Metric
                  label="Sale consideration"
                  value={inr(tax.consideration)}
                  hint="The total value of everything sold - the amount tax rules are applied to."
                />
                <Metric
                  label="Realized gains"
                  value={inr(tax.gains)}
                  tone={tax.gains > 0 ? "good" : "default"}
                />
                <Metric
                  label="Realized losses"
                  value={inr(tax.losses)}
                  tone={tax.losses < 0 ? "bad" : "default"}
                />
                <Metric
                  label="TDS withheld"
                  value={inr(tax.tds)}
                  hint="1% withheld on every sell (section 194S). It's a credit you claim back when filing, not an extra fee."
                />
              </div>
            )}
            {tax.usdt && tax.usdt.sells > 0 && (
              <div className="grid grid-cols-2 gap-3 border-t border-line/40 p-4 sm:grid-cols-4">
                <Metric label="USDT live sells" value={String(tax.usdt.sells)} />
                <Metric
                  label="Sale consideration (USDT)"
                  value={`$${tax.usdt.consideration.toLocaleString("en-US", { maximumFractionDigits: 2 })}`}
                  hint="Convert to INR at RBI/TTBR rate on transfer date for Schedule VDA."
                />
                <Metric
                  label="Realized gains (USDT)"
                  value={`$${tax.usdt.gains.toLocaleString("en-US", { maximumFractionDigits: 2 })}`}
                  tone={tax.usdt.gains > 0 ? "good" : "default"}
                />
                <Metric
                  label="Realized losses (USDT)"
                  value={`$${tax.usdt.losses.toLocaleString("en-US", { maximumFractionDigits: 2 })}`}
                  tone={tax.usdt.losses < 0 ? "bad" : "default"}
                />
              </div>
            )}
            <p className="px-4 py-2.5 text-[11px] leading-relaxed text-faint">
              Indicative only, not tax advice. VDA gains are taxed flat at 30%
              under section 115BBH and losses cannot be offset against gains;
              TDS withheld under section 194S is a credit you claim when filing.
              The CSV lists every live sell with its quote currency for your records.
            </p>
        </>
      </section>
      )}

      {tradeRows.length >= 500 && (
        <p className="text-center font-mono text-[11px] text-faint">
          Showing the most recent 500 trades.
        </p>
      )}
    </div>
  );
}
