"use client";
// "Compare the strategies" - backtests the 6 core templates against all coins over
// a user-chosen lookback, then summarizes by strategy (showing the top coin per
// strategy) or by coin (showing the top strategy per coin), with smooth Radix UI
// accordions to expand the remaining combos.
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import * as Accordion from "@radix-ui/react-accordion";
import { ACTIVE_TEMPLATES, type ActiveTemplate } from "@/lib/entitlements";
import { isFreeStarterTemplate } from "@/lib/pricing";
import { STRATEGY_META } from "@/lib/strategies";
import { simulate, FRICTION_PCT, type Candle } from "@/lib/strategy-sim";
import { addStrategiesAction } from "@/app/actions";
import { marketLabel } from "@/lib/coins";
import { CoinLogo } from "@/components/CoinLogo";
import { Select } from "@/components/Select";
import { useToast } from "@/components/Toast";
import { Spinner } from "@/components/Spinner";

const LIMIT = 1000;
const MIN_CLOSED = 3;
const RANGES = [
  { label: "3M", days: 90 },
  { label: "6M", days: 180 },
  { label: "1Y", days: 365 },
  { label: "2Y", days: 730 },
  { label: "MAX (~2.7Y)", days: LIMIT },
] as const;

interface Row {
  key: string; // `${template}|${market}`
  template: ActiveTemplate;
  market: string;
  net: number;
  closed: number;
  winRate: number | null;
  buyHold: number;
  eligible: boolean;
}

const pct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;

function compareRows(a: Row, b: Row): number {
  return (
    Number(b.eligible) - Number(a.eligible) ||
    b.net - a.net ||
    (b.winRate ?? 0) - (a.winRate ?? 0)
  );
}

export function BestStrategyFinder({
  markets,
  disabled,
  frictionPct = FRICTION_PCT,
  isPro = true,
  pricingEnforced = false,
}: {
  markets: string[];
  disabled?: boolean;
  frictionPct?: number;
  isPro?: boolean;
  pricingEnforced?: boolean;
}) {
  const [days, setDays] = useState<number>(730);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [ranDays, setRanDays] = useState<number>(730);
  const [groupBy, setGroupBy] = useState<"strategy" | "coin">("strategy");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [adding, startAdd] = useTransition();
  const abortRef = useRef<AbortController | null>(null);
  const toast = useToast();

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function run() {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setErr(null);
    setRows(null);
    setSel(new Set());
    try {
      const per = await Promise.all(
        markets.map(async (m) => {
          const r = await fetch(
            `/api/candles?pair=${encodeURIComponent(m)}&interval=1d&limit=${LIMIT}`,
            { signal: ac.signal },
          );
          if (!r.ok) return { market: m, candles: [] as Candle[] };
          const j = await r.json().catch(() => ({}));
          const all = Array.isArray(j.candles) ? (j.candles as Candle[]) : [];
          return { market: m, candles: all.slice(-days) };
        }),
      );
      if (ac.signal.aborted) return;
      const out: Row[] = [];
      for (const { market, candles } of per) {
        if (candles.length < 30) continue;
        const buyHold =
          candles.length > 1
            ? ((candles[candles.length - 1].c - candles[0].c) / candles[0].c) *
              100
            : 0;
        for (const t of ACTIVE_TEMPLATES) {
          const s = simulate(t, candles, null, frictionPct);
          out.push({
            key: `${t}|${market}`,
            template: t,
            market,
            net: s.totalNetPct,
            closed: s.closed,
            winRate: s.winRate,
            buyHold,
            eligible: s.closed >= MIN_CLOSED,
          });
        }
      }
      if (out.length === 0) {
        throw new Error("Could not load daily candles for any coin. Try again.");
      }
      out.sort(compareRows);
      const canAdd = (r: Row) =>
        !pricingEnforced || isPro || isFreeStarterTemplate(r.template);
      const best = out.find((r) => r.eligible && canAdd(r));
      setSel(best ? new Set([best.key]) : new Set());
      setRanDays(days);
      setRows(out);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setErr(
        e instanceof Error
          ? e.message
          : "Could not run the comparison. Please try again.",
      );
    } finally {
      if (abortRef.current === ac) setBusy(false);
    }
  }

  function toggle(key: string) {
    setSel((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }

  function addSelected() {
    if (!rows) return;
    const items = rows
      .filter((r) => sel.has(r.key))
      .map((r) => ({ template: r.template, market: r.market }));
    if (items.length === 0) return;
    startAdd(async () => {
      try {
        await addStrategiesAction(items);
        toast(
          `Added ${items.length} ${items.length === 1 ? "strategy" : "strategies"}`,
          "success",
        );
        setSel(new Set());
      } catch (e: any) {
        toast(e?.message ?? "Couldn't add the strategies", "error");
      }
    });
  }

  const byStrategy = useMemo(() => {
    if (!rows) return [];
    const map = new Map<ActiveTemplate, Row[]>();
    for (const r of rows) {
      const list = map.get(r.template);
      if (list) list.push(r);
      else map.set(r.template, [r]);
    }
    return Array.from(map.entries())
      .map(([template, list]) => {
        const sorted = [...list].sort(compareRows);
        return {
          id: template,
          template,
          best: sorted[0],
          items: sorted,
        };
      })
      .sort((a, b) => compareRows(a.best, b.best));
  }, [rows]);

  const byCoin = useMemo(() => {
    if (!rows) return [];
    const map = new Map<string, Row[]>();
    for (const r of rows) {
      const list = map.get(r.market);
      if (list) list.push(r);
      else map.set(r.market, [r]);
    }
    return Array.from(map.entries())
      .map(([market, list]) => {
        const sorted = [...list].sort(compareRows);
        return {
          id: market,
          market,
          best: sorted[0],
          items: sorted,
        };
      })
      .sort((a, b) => compareRows(a.best, b.best));
  }, [rows]);

  const rangeLabel =
    RANGES.find((r) => r.days === ranDays)?.label ?? `${ranDays} days`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-muted">
          Compare top strategies across all coins over
        </label>
        <Select
          size="sm"
          ariaLabel="Comparison time range"
          disabled={busy || disabled}
          value={String(days)}
          onChange={(v) => setDays(Number(v))}
          options={RANGES.map((r) => ({
            value: String(r.days),
            label: r.label,
          }))}
        />
        <button
          type="button"
          disabled={busy || disabled}
          onClick={run}
          className="inline-flex items-center gap-2 rounded-md bg-accent/10 px-3 py-1.5 text-sm font-medium text-accent transition-colors hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? <Spinner className="h-4 w-4" /> : <span aria-hidden="true">⇄</span>}
          {busy ? "Comparing…" : "Compare the strategies"}
        </button>
      </div>

      {err && (
        <p role="alert" className="text-xs text-loss">
          {err}
        </p>
      )}

      {rows && (
        <div className="rounded-lg bg-panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-sm bg-accent/15 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-accent">
                {ACTIVE_TEMPLATES.length} strategies · {byCoin.length} coins · {rangeLabel}
              </span>
              <span className="text-xs text-muted">
                Click any row to see all combinations.
              </span>
            </div>

            <div
              role="tablist"
              aria-label="Group comparison results"
              className="inline-flex rounded-md bg-inset p-0.5 font-mono text-[11px]"
            >
              {(
                [
                  ["strategy", "By strategy"],
                  ["coin", "By coin"],
                ] as const
              ).map(([mode, label]) => {
                const active = groupBy === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setGroupBy(mode)}
                    className={[
                      "rounded px-2.5 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                      active
                        ? "bg-white/10 font-medium text-fg"
                        : "text-muted hover:text-fg",
                    ].join(" ")}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <Accordion.Root
            key={groupBy}
            type="multiple"
            className="mt-3 space-y-2"
          >
            {(groupBy === "strategy" ? byStrategy : byCoin).map((group) => {
              const isStrategy = groupBy === "strategy";
              const best = group.best;
              const selectedCount = group.items.filter((r) =>
                sel.has(r.key),
              ).length;

              return (
                <Accordion.Item
                  key={group.id}
                  value={group.id}
                  className="group card overflow-hidden border border-transparent transition-[background-color,border-color] duration-200 hover:bg-white/[0.025] data-[state=open]:border-white/10 data-[state=open]:bg-white/[0.045]"
                >
                  <Accordion.Header asChild>
                    <h3>
                      <Accordion.Trigger className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition-[color,transform] duration-150 hover:text-white active:scale-[0.998] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
                        <div className="flex items-center gap-2.5">
                          {isStrategy ? (
                            <span className="text-sm font-medium text-fg">
                              {
                                STRATEGY_META[
                                  (group as (typeof byStrategy)[number]).template
                                ].label
                              }
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-2 text-sm font-medium text-fg">
                              <CoinLogo
                                market={
                                  (group as (typeof byCoin)[number]).market
                                }
                                size={16}
                              />
                              {marketLabel(
                                (group as (typeof byCoin)[number]).market,
                              )}
                            </span>
                          )}
                          {selectedCount > 0 && (
                            <span className="rounded-sm bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                              {selectedCount} selected
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                            <span className="text-[10px] uppercase tracking-wider text-faint">
                              Top:
                            </span>
                            {isStrategy ? (
                              <span className="inline-flex items-center gap-1.5 text-fg">
                                <CoinLogo market={best.market} size={13} />
                                {marketLabel(best.market)}
                              </span>
                            ) : (
                              <span className="text-fg">
                                {STRATEGY_META[best.template].label}
                              </span>
                            )}
                            <span
                              className={`tnum font-semibold ${best.net >= 0 ? "text-gain" : "text-loss"}`}
                            >
                              {best.closed ? pct(best.net) : "-"}
                            </span>
                            <span className="hidden text-[10px] text-faint sm:inline">
                              · {best.closed} trades
                            </span>
                          </div>

                          <span
                            aria-hidden="true"
                            className="relative grid h-6 w-6 shrink-0 place-items-center rounded-md bg-white/[0.04] transition-colors duration-200 group-data-[state=open]:bg-accent/15"
                          >
                            <span className="h-[1.5px] w-2.5 rounded-full bg-faint transition-colors duration-200 group-data-[state=open]:bg-accent" />
                            <span className="absolute h-2.5 w-[1.5px] rounded-full bg-faint transition-[transform,opacity,background-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-data-[state=open]:rotate-90 group-data-[state=open]:scale-75 group-data-[state=open]:opacity-0 motion-reduce:transition-none" />
                          </span>
                        </div>
                      </Accordion.Trigger>
                    </h3>
                  </Accordion.Header>

                  <Accordion.Content className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down motion-reduce:animate-none">
                    <div className="border-t border-line/60 px-4 py-3">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left font-mono text-[11px]">
                          <thead className="text-faint">
                            <tr>
                              <th className="w-6 py-1 pr-2" />
                              <th className="py-1 pr-3 font-medium uppercase tracking-wider">
                                {isStrategy ? "Coin" : "Strategy"}
                              </th>
                              <th className="py-1 pr-3 text-right font-medium uppercase tracking-wider">
                                Net
                              </th>
                              <th className="py-1 pr-3 text-right font-medium uppercase tracking-wider">
                                vs hold
                              </th>
                              <th className="py-1 pr-3 text-right font-medium uppercase tracking-wider">
                                Win rate
                              </th>
                              <th className="py-1 text-right font-medium uppercase tracking-wider">
                                Trades
                              </th>
                            </tr>
                          </thead>
                          <tbody className="[&>tr:nth-child(odd)]:bg-white/[0.015]">
                            {group.items.map((r) => {
                              const checked = sel.has(r.key);
                              const lockedPro =
                                pricingEnforced &&
                                !isPro &&
                                !isFreeStarterTemplate(r.template);
                              return (
                                <tr
                                  key={r.key}
                                  className={checked ? "text-fg" : "text-muted"}
                                >
                                  <td className="py-1.5 pr-2">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={lockedPro}
                                      onChange={() => toggle(r.key)}
                                      aria-label={`Add ${STRATEGY_META[r.template].label} on ${marketLabel(r.market)}`}
                                      className="h-3.5 w-3.5 accent-accent align-middle disabled:cursor-not-allowed disabled:opacity-40"
                                    />
                                  </td>
                                  <td className="py-1.5 pr-3">
                                    {isStrategy ? (
                                      <span className="inline-flex items-center gap-1.5">
                                        <CoinLogo market={r.market} size={13} />
                                        {marketLabel(r.market)}
                                      </span>
                                    ) : (
                                      <span>{STRATEGY_META[r.template].label}</span>
                                    )}
                                    {lockedPro && (
                                      <span className="ml-1.5 rounded-sm bg-accent/15 px-1 py-0.5 text-[9px] uppercase text-accent">
                                        pro
                                      </span>
                                    )}
                                    {!r.eligible && (
                                      <span
                                        className="ml-1.5 text-[9px] uppercase text-faint"
                                        title={`Fewer than ${MIN_CLOSED} closed trades`}
                                      >
                                        low data
                                      </span>
                                    )}
                                  </td>
                                  <td
                                    className={`py-1.5 pr-3 text-right tnum ${r.net >= 0 ? "text-gain" : "text-loss"}`}
                                  >
                                    {r.closed ? pct(r.net) : "-"}
                                  </td>
                                  <td className="py-1.5 pr-3 text-right tnum text-faint">
                                    {pct(r.buyHold)}
                                  </td>
                                  <td className="py-1.5 pr-3 text-right tnum">
                                    {r.winRate === null
                                      ? "-"
                                      : `${r.winRate.toFixed(0)}%`}
                                  </td>
                                  <td className="py-1.5 text-right tnum">
                                    {r.closed}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </Accordion.Content>
                </Accordion.Item>
              );
            })}
          </Accordion.Root>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="max-w-lg text-[10px] leading-relaxed text-faint">
              Ranked by net return after ~{frictionPct}% round-trip friction on
              daily candles over {rangeLabel}; templates need {MIN_CLOSED}+ closed
              trades to qualify. Past simulation results never guarantee live
              returns.
            </p>
            <button
              type="button"
              disabled={adding || sel.size === 0}
              onClick={addSelected}
              className="inline-flex shrink-0 items-center gap-2 rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
            >
              {adding && <Spinner className="h-4 w-4" />}
              Add {sel.size} selected
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
