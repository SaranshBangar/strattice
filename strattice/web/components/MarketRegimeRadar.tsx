import Link from "next/link";
import type { BtcRegimeStatus, StrategyRadarRow } from "@/lib/signal-radar";
import { strategyLabel } from "@/lib/strategies";
import { marketLabel } from "@/lib/coins";

export function MarketRegimeRadar({
  regime,
  rows,
  quoteLabel = "USDT",
}: {
  regime: BtcRegimeStatus;
  rows: StrategyRadarRow[];
  quoteLabel?: string;
}) {
  const pillClass = !regime.enabled
    ? "bg-white/10 text-muted"
    : regime.blocking
      ? "bg-warn/15 text-warn"
      : "bg-gain/15 text-gain";

  const pillLabel = !regime.enabled
    ? "Filter OFF"
    : regime.blocking
      ? "Risk-Off (Below 100d SMA)"
      : "Bullish (Above 100d SMA)";

  return (
    <section className="overflow-hidden card">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white/[0.03] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-faint">
            Market regime &amp; signal radar
          </span>
          <span
            className={`rounded-sm px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${pillClass}`}
          >
            {pillLabel}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted">
          {regime.close != null && regime.sma100 != null ? (
            <span>
              BTC ${regime.close.toLocaleString("en-US", { maximumFractionDigits: 0 })} vs 100d SMA $
              {regime.sma100.toLocaleString("en-US", { maximumFractionDigits: 0 })}{" "}
              {regime.pctVsSma != null
                ? `(${regime.pctVsSma >= 0 ? "+" : ""}${regime.pctVsSma.toFixed(1)}%)`
                : ""}
            </span>
          ) : (
            <span>{regime.label}</span>
          )}
          <Link
            href="/settings"
            className="text-accent underline-offset-2 hover:underline"
          >
            Regime filter →
          </Link>
        </div>
      </div>

      {regime.blocking && (
        <div className="border-b border-line bg-warn/5 px-4 py-2.5 text-xs text-dim">
          BTC is below its 100-day average, so trend-following buys are paused to protect capital.{" "}
          <span className="font-medium text-fg">Smart DCA</span> and{" "}
          <span className="font-medium text-fg">Portfolio Rebalance</span> bypass this filter, or you can toggle the filter in{" "}
          <Link href="/settings" className="text-accent hover:underline">
            Settings
          </Link>
          .
        </div>
      )}

      {rows.length === 0 ? (
        <div className="px-4 py-4 text-xs text-muted">
          No enabled strategies yet.{" "}
          <Link href="/strategies" className="text-accent hover:underline">
            Pick a strategy
          </Link>{" "}
          to see live entry triggers on your markets.
        </div>
      ) : (
        <div className="divide-y divide-line">
          {rows.map((row) => {
            const sigStyle = row.blockedByBtc
              ? "bg-warn/15 text-warn"
              : row.signal === "BUY"
                ? "bg-gain/15 text-gain"
                : row.signal === "SELL"
                  ? "bg-loss/15 text-loss"
                  : "bg-white/5 text-muted";
            const sigText = row.blockedByBtc ? "PAUSED (BTC)" : row.signal;
            return (
              <div
                key={`${row.template}:${row.market}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg">
                      {strategyLabel(row.template)}
                    </span>
                    <span className="font-mono text-[11px] text-muted">
                      {marketLabel(row.market)}
                    </span>
                    {row.bypassesBtcFilter && (
                      <span className="rounded-sm bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                        All-weather
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-faint">
                    {row.triggerHint}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {row.change30dPct != null && (
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        row.change30dPct >= 0 ? "text-gain" : "text-loss"
                      }`}
                    >
                      30d {row.change30dPct >= 0 ? "+" : ""}
                      {row.change30dPct.toFixed(1)}%
                    </span>
                  )}
                  <span
                    className={`rounded-sm px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${sigStyle}`}
                    title={`Assessed on cached daily closes (${quoteLabel} market mapping)`}
                  >
                    {sigText}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
