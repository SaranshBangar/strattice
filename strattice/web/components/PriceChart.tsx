"use client";
// Live market price chart. Seeds from /api/candles (Binance klines), then
// streams real trades over Binance WebSocket to tick the last candle in real
// time. The y-axis is sticky-quantized (useStickyDomain) so the scale holds
// still while the price moves. Candlesticks (default) or a close line, a volume
// strip, optional SMA-20/50 lines and Bollinger bands (20, 2σ - the band the
// bb_breakout strategy trades), a dashed "open" reference, and a crosshair with
// an OHLC + volume readout on hover. The "2m" range is a true live tape: fixed
// axes, scrolling line (LiveTape). Prices are Binance spot (USDT) converted to
// the viewer's display currency, so the header names the coin, not a pair.
import { useEffect, useMemo, useRef, useState } from "react";
import { toBinanceSymbol } from "@/lib/binance";
import { MARKETS, marketLabel } from "@/lib/coins";
import { CoinLogo } from "@/components/CoinLogo";
import { Select } from "@/components/Select";
import { Delta } from "@/components/Delta";
import { Spinner } from "@/components/Spinner";
import { sma, bandPath, bollinger } from "@/lib/chart-math";
import {
  C,
  GridLines,
  LegendKey,
  PlotLabel,
  RefLine,
  SplitArea,
} from "@/components/chart/primitives";
import { useStickyDomain } from "@/components/chart/useStickyDomain";
import { LiveTape, type LiveTapePoint } from "@/components/chart/LiveTape";
import { useBinanceTradeStream } from "@/components/chart/useBinanceTradeStream";

interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

// Selectable display *windows* (now → now−window) following the standard
// timeline vocabulary (lib/timeframes.ts): LIVE, 15M, 1H, 3H, 6H, 12H, 1D,
// 1W, 1M. Each maps to the candle granularity + count that fills exactly that
// span - the label is the window, not the bar width ("1H" shows the last hour,
// with 1-minute bars), so shorter windows are true zooms of the same data.
const WINDOWS: Record<
  string,
  { label: string; interval: string; limit: number }
> = {
  "15m": { label: "15M", interval: "1m", limit: 15 },
  "1h": { label: "1H", interval: "1m", limit: 60 },
  "3h": { label: "3H", interval: "1m", limit: 180 },
  "6h": { label: "6H", interval: "5m", limit: 72 },
  "12h": { label: "12H", interval: "5m", limit: 144 },
  "1d": { label: "1D", interval: "15m", limit: 96 },
  "1w": { label: "1W", interval: "1h", limit: 168 },
  "1mo": { label: "1M", interval: "2h", limit: 360 },
};
// "2m" is the live tape - a scrolling last-2-minutes line with fixed axes.
const LIVE_RANGE = "2m";
const RANGE_OPTIONS = [
  { value: LIVE_RANGE, label: "LIVE" },
  ...Object.entries(WINDOWS).map(([value, w]) => ({ value, label: w.label })),
];
const POLL_MS = 20000;
const TAPE_WINDOW_MS = 120_000;
const TAPE_TICK_MS = 500;
const TAPE_KEEP = 320; // window (240 pts) + SMA warm-up slack
const TAPE_CAP = 360; // prune in chunks so the epoch shifts rarely

const label = marketLabel;
// The chart shows one global (Binance) price per coin, so name the coin only:
// "BTC/INR" next to a converted USDT price would misstate the venue.
const coinOf = (p: string) => marketLabel(p).split("/")[0];
const fmtVol = (v: number) =>
  v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });
// Sub-cent coins (SHIB and friends) need more precision than majors.
const fmt = (n: number) =>
  n.toLocaleString("en-US", {
    maximumFractionDigits: n < 0.01 ? 6 : n < 10 ? 4 : 2,
  });

export function PriceChart({
  markets,
  fx = { symbol: "$", rate: 1 },
}: {
  markets?: string[];
  // Display conversion from the USD(T) prices Binance streams. rate=1, symbol=$
  // when the user prefers USD or the FX lookup failed.
  fx?: { symbol: string; rate: number };
}) {
  // One entry per coin: I-BTC_INR and B-BTC_USDT stream the same Binance symbol.
  const pairs = useMemo(() => {
    const seen = new Set<string>();
    return [...(markets ?? []), ...MARKETS].filter((p) => {
      const s = toBinanceSymbol(p) ?? p;
      if (seen.has(s)) return false;
      seen.add(s);
      return true;
    });
  }, [markets]);
  const [pair, setPair] = useState(pairs[0] ?? "I-BTC_INR");
  const [range, setRange] = useState("1h");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [tape, setTape] = useState<LiveTapePoint[]>([]);
  const [tapeOpen, setTapeOpen] = useState<number | null>(null);
  const [status, setStatus] = useState<"loading" | "ok" | "error">("loading");
  // A background refresh failed but we still have data - keep the chart, say so.
  const [degraded, setDegraded] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [showMa20, setShowMa20] = useState(true);
  const [showMa50, setShowMa50] = useState(false);
  const [showBB, setShowBB] = useState(false);
  const [mode, setMode] = useState<"candles" | "line">("candles");
  const svgRef = useRef<HTMLDivElement>(null);
  const live = range === LIVE_RANGE;
  const symbol = toBinanceSymbol(pair);
  // WS lifecycle (backoff reconnects + staleness) lives in the shared hook.
  const { priceRef, stale } = useBinanceTradeStream(symbol);

  useEffect(() => {
    let alive = true;
    const timers: number[] = [];

    if (range === LIVE_RANGE) {
      // ----- Live tape mode: seed 1s closes, then append every 500ms. -----
      setTape([]);
      setTapeOpen(null);
      setStatus("loading");
      setDegraded(false);
      fetch(
        `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=1s&limit=${TAPE_KEEP}`,
      )
        .then((r) => r.json())
        .then((rows: unknown) => {
          if (!alive || !Array.isArray(rows)) return;
          const seeded: LiveTapePoint[] = rows
            .map((row) => ({
              t: Number((row as (string | number)[])[0]),
              v: Number((row as string[])[4]),
            }))
            .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v));
          if (seeded.length) {
            priceRef.current = seeded[seeded.length - 1].v;
            setTape(seeded);
            setTapeOpen(seeded[seeded.length - 1].v);
            setStatus("ok");
          }
        })
        .catch(() => {
          if (alive) setStatus("error");
        });
      timers.push(
        window.setInterval(() => {
          const p = priceRef.current;
          if (p == null) return;
          setStatus("ok");
          setTapeOpen((o) => o ?? p);
          setTape((prev) => {
            const next = [...prev, { t: Date.now(), v: p }];
            return next.length > TAPE_CAP
              ? next.slice(next.length - TAPE_KEEP)
              : next;
          });
        }, TAPE_TICK_MS),
      );
    } else {
      // ----- Candle mode: poll klines, fold live trades into the last candle. -----
      let haveData = false;
      async function load(initial: boolean) {
        if (initial) {
          setStatus("loading");
          setDegraded(false);
        }
        try {
          const { interval, limit } = WINDOWS[range];
          const r = await fetch(
            `/api/candles?pair=${pair}&interval=${interval}&limit=${limit}`,
          );
          const j = await r.json();
          if (!alive) return;
          if (!r.ok || !Array.isArray(j.candles)) {
            // A failed refresh must not wipe a working chart - flag it instead.
            if (haveData) setDegraded(true);
            else setStatus("error");
            return;
          }
          haveData = true;
          setCandles(j.candles);
          setStatus("ok");
          setDegraded(false);
        } catch {
          if (!alive) return;
          if (haveData) setDegraded(true);
          else setStatus("error");
        }
      }
      load(true);
      timers.push(window.setInterval(() => load(false), POLL_MS));
      timers.push(
        window.setInterval(() => {
          const p = priceRef.current;
          if (p == null) return;
          priceRef.current = null;
          setCandles((prev) => {
            if (!prev.length) return prev;
            const lastC = prev[prev.length - 1];
            if (p === lastC.c) return prev;
            return [
              ...prev.slice(0, -1),
              {
                ...lastC,
                c: p,
                h: Math.max(lastC.h, p),
                l: Math.min(lastC.l, p),
              },
            ];
          });
        }, 400),
      );
    }

    return () => {
      alive = false;
      for (const t of timers) window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- symbol derives from pair; priceRef is a stable ref
  }, [pair, range]);

  const closes = candles.map((c) => c.c);
  const ma20 = useMemo(() => sma(closes, 20), [closes]);
  const ma50 = useMemo(() => sma(closes, 50), [closes]);
  const bb = useMemo(() => bollinger(closes, 20, 2), [closes]);
  const asCandles = mode === "candles";
  const open = closes[0];
  const last = live ? (tape[tape.length - 1]?.v ?? 0) : closes[closes.length - 1];
  const ref0 = live ? (tapeOpen ?? last) : open;
  const change = ref0 ? ((last - ref0) / ref0) * 100 : 0;
  const up = change >= 0;
  const stroke = up ? C.gain : C.loss;

  const W = 1000,
    H = 260,
    VH = 44, // volume strip height (px and viewBox units)
    N = 4;
  // Sticky quantized domain: the axis holds still while the last candle ticks.
  // Enabled overlays are included so an MA line never clips.
  let wLo = Infinity;
  let wHi = -Infinity;
  for (let i = 0; i < closes.length; i++) {
    const lo_i = asCandles ? candles[i].l : closes[i];
    const hi_i = asCandles ? candles[i].h : closes[i];
    if (lo_i < wLo) wLo = lo_i;
    if (hi_i > wHi) wHi = hi_i;
    if (showBB && bb.upper[i] != null) {
      wLo = Math.min(wLo, bb.lower[i]!);
      wHi = Math.max(wHi, bb.upper[i]!);
    }
    if (showMa20 && ma20[i] != null) {
      wLo = Math.min(wLo, ma20[i]!);
      wHi = Math.max(wHi, ma20[i]!);
    }
    if (showMa50 && ma50[i] != null) {
      wLo = Math.min(wLo, ma50[i]!);
      wHi = Math.max(wHi, ma50[i]!);
    }
  }
  const dom = useStickyDomain(wLo, wHi, {
    intervals: N,
    padFrac: 0.1,
    resetKey: `${pair}|${range}|${showMa20}|${showMa50}|${showBB}|${mode}`,
  });
  const lo = dom.lo;
  const hi = dom.hi;
  const span = hi - lo || 1;
  // Candles sit centered in equal slots (no half-bodies clipped at the edges);
  // the line runs edge to edge.
  const n = closes.length;
  const slot = W / Math.max(1, n);
  const x = (i: number) =>
    asCandles ? (i + 0.5) * slot : (i / Math.max(1, n - 1)) * W;
  const y = (v: number) => ((hi - v) / span) * H;
  const path = closes
    .map(
      (v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`,
    )
    .join(" ");
  const openBand =
    !asCandles && closes.length > 1 && open != null
      ? bandPath(closes, closes.map(() => open), x, y)
      : "";
  const bbBand =
    showBB && closes.length > 1
      ? (() => {
          const idx = closes.flatMap((_, i) => (bb.upper[i] != null ? [i] : []));
          if (idx.length < 2) return "";
          const top = idx.map((i, k) => `${k ? "L" : "M"}${x(i).toFixed(1)} ${y(bb.upper[i]!).toFixed(1)}`);
          const bot = [...idx].reverse().map((i) => `L${x(i).toFixed(1)} ${y(bb.lower[i]!).toFixed(1)}`);
          return `${top.join(" ")} ${bot.join(" ")} Z`;
        })()
      : "";
  const vMax = Math.max(1e-12, ...candles.map((c) => c.v || 0));
  const bodyW = Math.max(0.6, slot * 0.68);
  const linePathOf = (s: (number | null)[]) => {
    let d = "";
    let pen = false;
    for (let i = 0; i < s.length; i++) {
      const v = s[i];
      if (v == null) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
      pen = true;
    }
    return d.trimEnd();
  };
  const yTicks = dom.ticks;
  const tfmt = (t: number) => {
    const d = new Date(t);
    // Only the multi-day (1W/1M) windows need dates on the axis; the rest fit in a day.
    return range === "1w" || range === "1mo"
      ? d.toLocaleDateString("en-IN", { month: "2-digit", day: "2-digit" })
      : d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  };
  const xk = Math.min(5, candles.length);
  const xTickIdx =
    xk <= 1
      ? candles.slice(0, 1).map(() => 0)
      : Array.from({ length: xk }, (_, j) =>
          Math.round((j * (candles.length - 1)) / (xk - 1)),
        );
  const xTicks = xTickIdx.map((i) => tfmt(candles[i].t));

  function onMove(e: React.MouseEvent) {
    const el = svgRef.current;
    if (!el || closes.length < 2) return;
    const rect = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setHover(
      asCandles
        ? Math.min(closes.length - 1, Math.floor(frac * closes.length))
        : Math.round(frac * (closes.length - 1)),
    );
  }

  const hoverCandle = hover != null ? candles[hover] : null;
  const money = (v: number) => `${fx.symbol}${fmt(v * fx.rate)}`;
  const openVisible =
    open != null && y(open) > -H * 0.02 && y(open) < H * 1.02;

  const legendItems = [
    ...(asCandles
      ? [
          { label: "up", color: C.gain, kind: "area" as const },
          { label: "down", color: C.loss, kind: "area" as const },
        ]
      : [{ label: "price", color: stroke, kind: "line" as const }]),
    ...(showMa20
      ? [{ label: "MA20", color: C.accent, kind: "line" as const }]
      : []),
    ...(showMa50
      ? [{ label: "MA50", color: C.accentHi, kind: "dash" as const }]
      : []),
    ...(showBB
      ? [{ label: "Bollinger 20", color: C.muted, kind: "area" as const }]
      : []),
    ...(asCandles
      ? []
      : [
          { label: "above open", color: C.gain, kind: "area" as const },
          { label: "below open", color: C.loss, kind: "area" as const },
        ]),
  ];

  const maChip = (on: boolean, toggle: () => void, text: string) => (
    <button
      onClick={toggle}
      aria-pressed={on}
      className={`rounded-md px-2 py-1 font-mono text-[11px] transition-colors ${
        on ? "bg-accent/15 text-accent" : "text-faint hover:text-muted"
      }`}
    >
      {text}
    </button>
  );

  return (
    <section className="card min-w-0 overflow-hidden">
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold tracking-tight text-dim">
              <CoinLogo market={pair} size={18} />
              {coinOf(pair)}
            </h3>
            {status === "ok" && last > 0 && (
              <>
                <span className="font-mono text-lg font-semibold tnum text-fg">
                  {money(last)}
                </span>
                <Delta value={change} suffix="%" className="text-xs" />
              </>
            )}
          </div>
          <p
            className={`mt-0.5 font-mono text-[11px] ${stale || degraded ? "text-accent" : "text-faint"}`}
            role={stale || degraded ? "status" : undefined}
          >
            {status === "loading"
              ? "loading…"
              : status === "error"
                ? "market data unavailable"
                : stale
                  ? "tape stalled · reconnecting in the background"
                  : degraded
                    ? "refresh failing · showing the last good data"
                    : live
                      ? "scrolling live tape · last 2 minutes"
                      : `last ${WINDOWS[range]?.label ?? range} · Binance spot price, streaming live`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!live && (
            <div className="flex items-center gap-0.5">
              <div
                role="group"
                aria-label="Chart type"
                className="mr-1.5 flex items-center rounded-md bg-inset/70 p-0.5"
              >
                {(["candles", "line"] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => setMode(m)}
                    aria-pressed={mode === m}
                    className={`rounded px-2 py-0.5 font-mono text-[11px] capitalize transition-colors ${
                      mode === m ? "bg-white/10 text-fg" : "text-faint hover:text-muted"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {maChip(showMa20, () => setShowMa20((v) => !v), "MA20")}
              {maChip(showMa50, () => setShowMa50((v) => !v), "MA50")}
              {maChip(showBB, () => setShowBB((v) => !v), "BB")}
            </div>
          )}
          <Select
            size="sm"
            ariaLabel="Market"
            value={pair}
            onChange={setPair}
            options={pairs.map((p) => ({
              value: p,
              label: coinOf(p),
              icon: <CoinLogo market={p} size={14} />,
            }))}
          />
          <Select
            size="sm"
            ariaLabel="Range"
            value={range}
            onChange={setRange}
            options={RANGE_OPTIONS}
          />
        </div>
      </div>

      <div className="p-3 pt-0">
        {status === "error" ? (
          <div className="grid h-[260px] place-items-center text-center text-sm text-muted">
            <div>
              <p>Could not load market data for {label(pair)}.</p>
              <p className="mt-1 font-mono text-[11px] text-faint">
                retrying automatically (your strategies and the bot are not
                affected, this chart is display-only
              </p>
            </div>
          </div>
        ) : live ? (
          tape.length < 2 ? (
            <div className="grid h-[260px] place-items-center gap-2 text-sm text-faint">
              <Spinner className="h-5 w-5" />
              Connecting to live tape…
            </div>
          ) : (
            <LiveTape
              points={tape}
              windowMs={TAPE_WINDOW_MS}
              tickMs={TAPE_TICK_MS}
              height={260}
              fmtY={money}
              overlays={[
                {
                  id: "sma20",
                  label: "20-tick avg",
                  period: 20,
                  kind: "sma",
                  color: C.accent,
                },
              ]}
              baseline={tapeOpen}
              domainKey={pair}
              ariaLabel={`${label(pair)} live price, last 2 minutes`}
            />
          )
        ) : closes.length < 2 ? (
          <div className="grid h-[260px] place-items-center gap-2 text-sm text-faint">
            <Spinner className="h-5 w-5" />
            Loading candles…
          </div>
        ) : (
          <div>
            <div className="mb-1.5 flex justify-end pr-1">
              <LegendKey items={legendItems} />
            </div>
            <div className="grid" style={{ gridTemplateColumns: "4.5rem 1fr" }}>
              {/* Y (price) axis */}
              <div className="relative" style={{ height: 260 }}>
                {yTicks.map((v, i) => (
                  <span
                    key={`${i}-${fmt(v * fx.rate)}`}
                    className="tick-in absolute right-2 -translate-y-1/2 whitespace-nowrap font-mono text-[10px] leading-none tabular-nums text-faint"
                    style={{ top: `${(i / N) * 100}%` }}
                  >
                    {money(v)}
                  </span>
                ))}
                {/* hovered-price pill hugging the plot edge */}
                {hover != null && (
                  <span
                    className="absolute right-0 z-10 -translate-y-1/2 rounded-sm bg-inset px-1 py-0.5 font-mono text-[10px] leading-none tabular-nums text-dim"
                    style={{ top: `${(y(closes[hover]) / H) * 100}%` }}
                  >
                    {money(closes[hover])}
                  </span>
                )}
              </div>
              {/* Plot */}
              <div
                className="relative"
                style={{ height: 260 }}
                ref={svgRef}
                onMouseMove={onMove}
                onMouseLeave={() => setHover(null)}
              >
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  preserveAspectRatio="none"
                  width="100%"
                  style={{ height: 260, display: "block" }}
                  role="img"
                  aria-label={`${label(pair)} price`}
                >
                  <GridLines n={N} W={W} H={H} />
                  {/* Vertical guidelines aligned with the time-axis ticks */}
                  {xTickIdx.map((idx, i) => (
                    <line
                      key={`vx${i}`}
                      x1={x(idx)}
                      x2={x(idx)}
                      y1={0}
                      y2={H}
                      stroke={C.line}
                      strokeWidth={1}
                      strokeOpacity={0.6}
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                  {/* Axis frame: y-axis on the left, x-axis on the bottom */}
                  <line x1={0} x2={0} y1={0} y2={H} stroke={C.axis} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  <line x1={0} x2={W} y1={H} y2={H} stroke={C.axis} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  {/* Green above the open, red below - where the price has been. */}
                  {openBand && (
                    <SplitArea
                      d={openBand}
                      baselineY={y(open)}
                      W={W}
                      H={H}
                      id="pc-open"
                      opacity={0.08}
                    />
                  )}
                  {openVisible && <RefLine y={y(open)} W={W} />}
                  {bbBand && (
                    <>
                      <path d={bbBand} fill={C.muted} fillOpacity={0.08} stroke="none" />
                      <path
                        d={linePathOf(bb.upper)}
                        fill="none"
                        stroke={C.muted}
                        strokeOpacity={0.55}
                        strokeWidth={1}
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        d={linePathOf(bb.lower)}
                        fill="none"
                        stroke={C.muted}
                        strokeOpacity={0.55}
                        strokeWidth={1}
                        vectorEffect="non-scaling-stroke"
                      />
                    </>
                  )}
                  {showMa50 && (
                    <path
                      d={linePathOf(ma50)}
                      fill="none"
                      stroke={C.accentHi}
                      strokeWidth={1.5}
                      strokeDasharray="6 4"
                      vectorEffect="non-scaling-stroke"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  )}
                  {showMa20 && (
                    <path
                      d={linePathOf(ma20)}
                      fill="none"
                      stroke={C.accent}
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  )}
                  {asCandles ? (
                    candles.map((c, i) => {
                      const col = c.c >= c.o ? C.gain : C.loss;
                      const top = y(Math.max(c.o, c.c));
                      const bot = y(Math.min(c.o, c.c));
                      return (
                        <g key={c.t} opacity={hover == null || hover === i ? 1 : 0.85}>
                          <line
                            x1={x(i)}
                            x2={x(i)}
                            y1={y(c.h)}
                            y2={y(c.l)}
                            stroke={col}
                            strokeWidth={1}
                            vectorEffect="non-scaling-stroke"
                          />
                          <rect
                            x={x(i) - bodyW / 2}
                            y={top}
                            width={bodyW}
                            height={Math.max(bot - top, 0.8)}
                            fill={col}
                          />
                        </g>
                      );
                    })
                  ) : (
                    <path
                      d={path}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  )}
                  {hover != null && (
                    <>
                      <line
                        x1={x(hover)}
                        x2={x(hover)}
                        y1={0}
                        y2={H}
                        stroke={C.faint}
                        strokeWidth={1}
                        strokeDasharray="3 3"
                        vectorEffect="non-scaling-stroke"
                      />
                      <line
                        x1={0}
                        x2={W}
                        y1={y(closes[hover])}
                        y2={y(closes[hover])}
                        stroke={C.faint}
                        strokeWidth={1}
                        strokeDasharray="3 3"
                        vectorEffect="non-scaling-stroke"
                      />
                      <circle
                        cx={x(hover)}
                        cy={y(closes[hover])}
                        r={3.5}
                        fill={stroke}
                        vectorEffect="non-scaling-stroke"
                      />
                    </>
                  )}
                </svg>
                {openVisible && (
                  <PlotLabel yFrac={y(open) / H} xFrac={0.99} color={C.faint}>
                    open
                  </PlotLabel>
                )}
                {/* Pulsing head of the live tape */}
                <div
                  className="pointer-events-none absolute"
                  style={{
                    right: -4,
                    top: `${(y(last) / H) * 100}%`,
                    transform: "translateY(-50%)",
                    transition: "top 0.4s linear",
                  }}
                >
                  <span className="relative flex h-2 w-2">
                    <span
                      className="absolute inline-flex h-full w-full animate-ping rounded-[1px] opacity-70"
                      style={{ backgroundColor: stroke }}
                    />
                    <span
                      className="relative inline-flex h-2 w-2 rounded-[1px]"
                      style={{ backgroundColor: stroke }}
                    />
                  </span>
                </div>
                {hoverCandle && (
                  <div
                    className={`pointer-events-none absolute top-2 rounded-md bg-panel/95 px-2.5 py-1.5 font-mono text-[11px] shadow-xl backdrop-blur ${
                      hover != null && hover < closes.length / 2 ? "right-2" : "left-2"
                    }`}
                  >
                    {asCandles ? (
                      <div className="grid grid-cols-[auto_auto] gap-x-2 tnum">
                        {(
                          [
                            ["O", hoverCandle.o],
                            ["H", hoverCandle.h],
                            ["L", hoverCandle.l],
                            ["C", hoverCandle.c],
                          ] as const
                        ).map(([k, v]) => (
                          <span key={k} className="contents">
                            <span className="text-faint">{k}</span>
                            <span
                              className={
                                k === "C"
                                  ? hoverCandle.c >= hoverCandle.o
                                    ? "text-gain"
                                    : "text-loss"
                                  : "text-fg"
                              }
                            >
                              {money(v)}
                            </span>
                          </span>
                        ))}
                        <span className="text-faint">V</span>
                        <span className="text-dim">{fmtVol(hoverCandle.v)}</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-[2px] w-3 rounded-full"
                          style={{ background: stroke }}
                          aria-hidden="true"
                        />
                        <span className="tnum text-fg">
                          {money(hoverCandle.c)}
                        </span>
                      </div>
                    )}
                    {showMa20 && hover != null && ma20[hover] != null && (
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span
                          className="h-[2px] w-3 rounded-full"
                          style={{ background: C.accent }}
                          aria-hidden="true"
                        />
                        <span className="tnum text-dim">
                          {money(ma20[hover]!)}
                        </span>
                        <span className="text-faint">MA20</span>
                      </div>
                    )}
                    {showBB && hover != null && bb.upper[hover] != null && (
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span
                          className="h-2 w-3 rounded-[2px]"
                          style={{ background: C.muted, opacity: 0.4 }}
                          aria-hidden="true"
                        />
                        <span className="tnum text-dim">
                          {money(bb.lower[hover]!)} – {money(bb.upper[hover]!)}
                        </span>
                        <span className="text-faint">BB</span>
                      </div>
                    )}
                    {showMa50 && hover != null && ma50[hover] != null && (
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span
                          className="h-[2px] w-3 rounded-full"
                          style={{ background: C.accentHi }}
                          aria-hidden="true"
                        />
                        <span className="tnum text-dim">
                          {money(ma50[hover]!)}
                        </span>
                        <span className="text-faint">MA50</span>
                      </div>
                    )}
                    <div className="mt-0.5 text-faint">
                      {new Date(hoverCandle.t).toLocaleString("en-IN", {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </div>
                  </div>
                )}
              </div>
              {/* Volume strip, aligned with the price slots */}
              <div className="mt-1 flex items-end justify-end pb-0.5 pr-2 font-mono text-[9px] uppercase tracking-wider text-faint">
                vol
              </div>
              <svg
                viewBox={`0 0 ${W} ${VH}`}
                preserveAspectRatio="none"
                width="100%"
                style={{ height: VH, display: "block" }}
                className="mt-1"
                aria-hidden="true"
              >
                {candles.map((c, i) => {
                  const h = ((c.v || 0) / vMax) * (VH - 2);
                  return (
                    <rect
                      key={c.t}
                      x={x(i) - bodyW / 2}
                      y={VH - h}
                      width={bodyW}
                      height={h}
                      fill={c.c >= c.o ? C.gain : C.loss}
                      fillOpacity={hover === i ? 0.75 : 0.35}
                    />
                  );
                })}
                <line x1={0} x2={W} y1={VH} y2={VH} stroke={C.axis} strokeWidth={1} vectorEffect="non-scaling-stroke" />
              </svg>
              {/* Corner + X (time) axis */}
              <div />
              <div className="flex justify-between gap-1 overflow-hidden pt-1.5 font-mono text-[10px] tabular-nums text-faint">
                {xTicks.map((t, i) => (
                  <span key={i} className="shrink-0 whitespace-nowrap">
                    {t}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
      <p className="px-4 pb-3 text-[11px] leading-relaxed text-faint [html.pro_&]:hidden">
        Each candle is one bar: the body spans open to close (green = closed
        higher), the wicks the high and low. The gold line is the 20-bar
        average; BB adds the 2σ Bollinger bands - a close above the upper band is
        exactly what the Bollinger Breakout strategy buys. The bars underneath
        are traded volume.
      </p>
    </section>
  );
}
