"use client";
import { useState, useTransition } from "react";
import {
  adminSendTestOpsAlertAction,
  clearOpsErrorsAction,
} from "@/app/actions";
import type { OpsOverview } from "@/lib/ops";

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
}: {
  overview: OpsOverview;
  serverNow: number;
}) {
  const [pending, startTransition] = useTransition();
  const [testPending, startTest] = useTransition();
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const nowSec = Math.floor(serverNow / 1000);
  const latestBackup = overview.backups[0] ?? null;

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
            Logged Errors
          </div>
          <div className="mt-1.5 font-mono text-lg font-semibold text-fg tabular-nums">
            {overview.errors.length}
          </div>
        </div>
      </div>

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
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
            Recent Operational Errors
          </h3>
          {overview.errors.length > 0 && (
            <button
              type="button"
              disabled={pending}
              onClick={() => startTransition(() => clearOpsErrorsAction())}
              className="btn-ghost px-2.5 py-1 text-xs"
            >
              {pending ? "Clearing..." : "Clear log"}
            </button>
          )}
        </div>
        {overview.errors.length === 0 ? (
          <p className="p-4 font-mono text-xs text-faint">
            No operational errors logged.
          </p>
        ) : (
          <div className="divide-y divide-line">
            {overview.errors.map((e) => (
              <div key={e.id} className="space-y-1 px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono">
                    <span className="rounded bg-loss/15 px-1.5 py-0.5 text-[10px] uppercase text-loss">
                      {e.level}
                    </span>
                    <span className="font-semibold text-fg">{e.source}</span>
                  </div>
                  <span className="font-mono text-[11px] text-faint">
                    {ageLabel(e.created_at, nowSec)}
                  </span>
                </div>
                <p className="break-words font-mono text-[11px] text-muted">
                  {e.message}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
