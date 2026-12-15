"use client";
import { useState, useTransition } from "react";
import {
  adminSendTestOpsAlertAction,
  clearOpsErrorsAction,
  dismissOpsErrorAction,
} from "@/app/actions";
import type { AdminAuditLogRow, OpsOverview } from "@/lib/ops";
import type { AdminExecutionTelemetry } from "@/lib/queries";
import type { BtcRegimeStatus, StrategyRadarRow } from "@/lib/signal-radar";
import { strategyLabel } from "@/lib/strategies";

function ageLabel(tsSec: number | null, nowSec: number): string {
  if (!tsSec) return "Never";
  const diff = Math.max(0, nowSec - tsSec);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function AdminOpsService({
  overview,
  serverNow,
  btcRegime,
  marketSignals = [],
  telemetry,
  auditLogs = [],
}: {
  overview: OpsOverview;
  serverNow: number;
  btcRegime?: BtcRegimeStatus;
  marketSignals?: StrategyRadarRow[];
  telemetry?: AdminExecutionTelemetry;
  auditLogs?: AdminAuditLogRow[];
}) {
  const [pending, startTransition] = useTransition();
  const [testPending, startTest] = useTransition();
  const [errFilter, setErrFilter] = useState<"24h" | "all">("24h");
  const [dismissingId, setDismissingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const nowSec = Math.floor(serverNow / 1000);
  const latestBackup = overview.backups[0] ?? null;
  const visibleErrors =
    errFilter === "24h"
      ? overview.errors.filter((e) => nowSec - e.created_at < 86_400)
      : overview.errors;

  function dismissOne(id: string) {
    setDismissingId(id);
    startTransition(async () => {
      try {
        await dismissOpsErrorAction(id);
      } finally {
        setDismissingId(null);
      }
    });
  }

  function sendTestAlert() {
    setTestResult(null);
    startTest(async () => {
      try {
        const res = await adminSendTestOpsAlertAction();
        setTestResult(
          res.ok
            ? { ok: true, text: `Test alert sent to ${res.recipient}.` }
            : { ok: false, text: res.error || "Failed to send test alert." },
        );
      } catch (e) {
        setTestResult({
          ok: false,
          text: e instanceof Error ? e.message : "Failed to send test alert.",
        });
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="card p-4">
          <div className="font-mono text-[11px] uppercase tracking-wider text-faint">
            FX Rate Cache
          </div>
          <div className="mt-1.5 font-mono text-lg font-semibold text-fg tabular-nums">
            {ageLabel(overview.fxUpdatedAt, nowSec)}
          </div>
        </div>
        <div className="card p-4">
          <div className="font-mono text-[11px] uppercase tracking-wider text-faint">
            Candle Cache Pairs
          </div>
          <div className="mt-1.5 font-mono text-lg font-semibold text-fg tabular-nums">
            {overview.candlePairs}{" "}
            <span className="text-xs font-normal text-muted">
              ({ageLabel(overview.candleUpdatedAt, nowSec)})
            </span>
          </div>
        </div>
        <div className="card p-4">
          <div className="font-mono text-[11px] uppercase tracking-wider text-faint">
            Latest R2 Backup
          </div>
          <div className="mt-1.5 font-mono text-lg font-semibold text-fg tabular-nums">
            {latestBackup
              ? `${ageLabel(latestBackup.created_at, nowSec)} (${fmtBytes(latestBackup.bytes)})`
              : "Pending"}
          </div>
        </div>
        <div className="card p-4">
          <div className="font-mono text-[11px] uppercase tracking-wider text-faint">
            Logged Errors (24h / All)
          </div>
          <div className="mt-1.5 font-mono text-lg font-semibold text-fg tabular-nums">
            {overview.errors.filter((e) => nowSec - e.created_at < 86_400).length} /{" "}
            {overview.errors.length}
          </div>
        </div>
      </div>

      {telemetry && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="card p-4">
            <div className="font-mono text-[11px] uppercase tracking-wider text-faint">
              24h Trades Executed
            </div>
            <div className="mt-1.5 font-mono text-lg font-semibold text-fg tabular-nums">
              {telemetry.trades24hTotal}{" "}
              <span className="text-xs font-normal text-muted">
                ({telemetry.trades24hLive} live · {telemetry.trades24hPaper} paper)
              </span>
            </div>
          </div>
          <div className="card p-4">
            <div className="font-mono text-[11px] uppercase tracking-wider text-faint">
              24h Failed Orders
            </div>
            <div
              className={`mt-1.5 font-mono text-lg font-semibold tabular-nums ${
                telemetry.failedOrders24h > 0 ? "text-loss" : "text-gain"
              }`}
            >
              {telemetry.failedOrders24h}
            </div>
          </div>
          <div className="card p-4">
            <div className="font-mono text-[11px] uppercase tracking-wider text-faint">
              TradingView Queue
            </div>
            <div className="mt-1.5 font-mono text-lg font-semibold text-fg tabular-nums">
              {telemetry.webhooksPending} pending
            </div>
          </div>
          <div className="card p-4">
            <div className="font-mono text-[11px] uppercase tracking-wider text-faint">
              24h Webhooks
            </div>
            <div className="mt-1.5 font-mono text-lg font-semibold text-fg tabular-nums">
              {telemetry.webhooksExecuted24h} ok /{" "}
              <span
                className={
                  telemetry.webhooksFailed24h > 0 ? "text-loss" : "text-muted"
                }
              >
                {telemetry.webhooksFailed24h} failed
              </span>
            </div>
          </div>
        </div>
      )}

      {btcRegime && (
        <section className="card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div className="flex items-center gap-2">
              <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
                Live Market Regime &amp; Signal Monitor
              </h3>
              <span
                className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                  btcRegime.blocking
                    ? "bg-warn/15 text-warn"
                    : "bg-gain/15 text-gain"
                }`}
              >
                {btcRegime.blocking ? "Below 100d SMA (Risk-Off)" : "Above 100d SMA (Risk-On)"}
              </span>
            </div>
            {btcRegime.close != null && btcRegime.sma100 != null && (
              <span className="font-mono text-xs text-muted">
                BTC ${btcRegime.close.toLocaleString("en-US", { maximumFractionDigits: 0 })} vs
                SMA100 ${btcRegime.sma100.toLocaleString("en-US", { maximumFractionDigits: 0 })} (
                {btcRegime.pctVsSma != null
                  ? `${btcRegime.pctVsSma >= 0 ? "+" : ""}${btcRegime.pctVsSma.toFixed(1)}%`
                  : "-"}
                )
              </span>
            )}
          </div>
          {marketSignals.length > 0 && (
            <div className="grid gap-2 p-4 sm:grid-cols-2 lg:grid-cols-3">
              {marketSignals.map((sig) => (
                <div
                  key={`${sig.template}:${sig.market}`}
                  className="flex items-center justify-between rounded-md border border-line bg-inset px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-fg">
                      {strategyLabel(sig.template)}
                    </div>
                    <div className="truncate font-mono text-[10px] text-faint">
                      {sig.market} · {sig.triggerHint}
                    </div>
                  </div>
                  <span
                    className={`ml-2 shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                      sig.blockedByBtc
                        ? "bg-warn/15 text-warn"
                        : sig.signal === "BUY"
                          ? "bg-gain/15 text-gain"
                          : sig.signal === "SELL"
                            ? "bg-loss/15 text-loss"
                            : "bg-white/5 text-muted"
                    }`}
                  >
                    {sig.blockedByBtc ? "PAUSED" : sig.signal}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
            Watchdog Alerts
          </h3>
          <div className="flex items-center gap-3">
            {testResult && (
              <span
                className={`font-mono text-[11px] ${
                  testResult.ok ? "text-gain" : "text-loss"
                }`}
              >
                {testResult.text}
              </span>
            )}
            <button
              type="button"
              disabled={testPending}
              onClick={sendTestAlert}
              className="btn-ghost px-2.5 py-1 text-xs"
            >
              {testPending ? "Sending..." : "Send test alert email"}
            </button>
          </div>
        </div>
        {overview.alerts.length === 0 ? (
          <p className="p-4 font-mono text-xs text-faint">
            No watchdog checks recorded yet. Runs every 5 minutes on the D1 gateway worker.
          </p>
        ) : (
          <div className="divide-y divide-line">
            {overview.alerts.map((a) => (
              <div
                key={a.key}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                      a.status === "ok"
                        ? "bg-gain/15 text-gain"
                        : "bg-loss/15 text-loss"
                    }`}
                  >
                    {a.status}
                  </span>
                  <span className="font-mono font-medium text-fg">{a.key}</span>
                  {a.last_message && (
                    <span className="text-muted">{a.last_message}</span>
                  )}
                </div>
                <span className="font-mono text-[11px] text-faint">
                  {ageLabel(a.updated_at, nowSec)} · fails={a.fail_count}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card overflow-hidden">
        <div className="border-b border-line px-4 py-3">
          <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
            D1 to R2 Backups
          </h3>
        </div>
        {overview.backups.length === 0 ? (
          <p className="p-4 font-mono text-xs text-faint">
            No backups recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-line bg-inset text-[10px] uppercase tracking-wider text-faint">
                  <th className="px-4 py-2">When</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2">Object Key</th>
                  <th className="px-4 py-2 text-right">Size</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {overview.backups.map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-2 text-muted">
                      {ageLabel(b.created_at, nowSec)}
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                          b.status === "ok"
                            ? "bg-gain/15 text-gain"
                            : "bg-loss/15 text-loss"
                        }`}
                      >
                        {b.status}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-fg">{b.object_key}</td>
                    <td className="px-4 py-2 text-right text-muted tabular-nums">
                      {fmtBytes(b.bytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex items-center gap-3">
            <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
              Recent Operational Errors
            </h3>
            <div className="inline-flex rounded border border-line bg-inset p-0.5 font-mono text-[10px]">
              <button
                type="button"
                onClick={() => setErrFilter("24h")}
                className={`rounded px-2 py-0.5 ${
                  errFilter === "24h"
                    ? "bg-panel text-fg"
                    : "text-faint hover:text-fg"
                }`}
              >
                Last 24h ({overview.errors.filter((e) => nowSec - e.created_at < 86_400).length})
              </button>
              <button
                type="button"
                onClick={() => setErrFilter("all")}
                className={`rounded px-2 py-0.5 ${
                  errFilter === "all"
                    ? "bg-panel text-fg"
                    : "text-faint hover:text-fg"
                }`}
              >
                All ({overview.errors.length})
              </button>
            </div>
          </div>
          {overview.errors.length > 0 && (
            <button
              type="button"
              disabled={pending}
              onClick={() => startTransition(() => clearOpsErrorsAction())}
              className="btn-ghost px-2.5 py-1 text-xs"
            >
              {pending ? "Clearing..." : "Clear all"}
            </button>
          )}
        </div>
        {visibleErrors.length === 0 ? (
          <p className="p-4 font-mono text-xs text-faint">
            No operational errors logged in this window.
          </p>
        ) : (
          <div className="divide-y divide-line">
            {visibleErrors.map((e) => (
              <div key={e.id} className="space-y-1 px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono">
                    <span className="rounded bg-loss/15 px-1.5 py-0.5 text-[10px] uppercase text-loss">
                      {e.level}
                    </span>
                    <span className="font-semibold text-fg">{e.source}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-faint">
                      {ageLabel(e.created_at, nowSec)}
                    </span>
                    <button
                      type="button"
                      disabled={pending && dismissingId === e.id}
                      onClick={() => dismissOne(e.id)}
                      className="rounded bg-white/5 px-2 py-0.5 font-mono text-[10px] text-muted hover:bg-white/15 hover:text-fg"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
                <p className="break-words font-mono text-[11px] text-muted">
                  {e.message}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card overflow-hidden">
        <div className="border-b border-line px-4 py-3">
          <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
            Admin Audit Log
          </h3>
        </div>
        {auditLogs.length === 0 ? (
          <p className="p-4 font-mono text-xs text-faint">
            No admin actions logged yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-line bg-inset text-[10px] uppercase tracking-wider text-faint">
                  <th className="px-4 py-2">When</th>
                  <th className="px-4 py-2">Admin</th>
                  <th className="px-4 py-2">Action</th>
                  <th className="px-4 py-2">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-2 text-muted">
                      {ageLabel(log.created_at, nowSec)}
                    </td>
                    <td className="px-4 py-2 text-dim">{log.admin_email}</td>
                    <td className="px-4 py-2 text-fg">{log.action}</td>
                    <td className="px-4 py-2 text-faint">
                      {log.target_user_id ?? log.details_json ?? "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
