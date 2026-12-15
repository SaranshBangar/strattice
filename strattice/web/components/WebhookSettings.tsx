"use client";
import { useState, useTransition } from "react";
import {
  rotateWebhookTokenAction,
  toggleWebhookEnabledAction,
} from "@/app/actions";
import type { WebhookOverview } from "@/lib/webhooks";
import { Toggle } from "@/components/NotificationSettings";
import { useToast } from "@/components/Toast";

export function WebhookSettings({
  initial,
  origin,
}: {
  initial: WebhookOverview;
  origin: string;
}) {
  const toast = useToast();
  const [overview, setOverview] = useState(initial);
  const [showToken, setShowToken] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [pending, start] = useTransition();

  const endpointUrl = `${origin.replace(/\/+$/, "")}/api/webhooks/tradingview`;
  const samplePayload = JSON.stringify(
    {
      token: overview.token,
      market: "BTC_USDT",
      action: "buy",
      note: "{{strategy.order.comment}}",
    },
    null,
    2,
  );

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} copied`, "success");
    } catch {
      toast("Could not copy to clipboard", "error");
    }
  }

  function toggleEnabled() {
    const next = !overview.enabled;
    setOverview((o) => ({ ...o, enabled: next }));
    start(async () => {
      try {
        await toggleWebhookEnabledAction(next);
        toast(
          next ? "TradingView webhook enabled" : "TradingView webhook paused",
          "success",
        );
      } catch {
        setOverview((o) => ({ ...o, enabled: !next }));
        toast("Could not update webhook status", "error");
      }
    });
  }

  function rotate() {
    start(async () => {
      try {
        const res = await rotateWebhookTokenAction();
        setOverview((o) => ({
          ...o,
          token: res.token,
          enabled: res.enabled,
          lastUsedAt: res.lastUsedAt,
        }));
        setConfirmRotate(false);
        setShowToken(true);
        toast("Webhook secret rotated. Update your TradingView alerts.", "success");
      } catch {
        toast("Could not rotate webhook secret", "error");
      }
    });
  }

  const maskedToken = `${overview.token.slice(0, 8)}...${overview.token.slice(-4)}`;

  return (
    <section className="card p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-sm font-semibold tracking-tight text-dim">
            TradingView webhook execution
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Trigger your Strattice bot directly from any TradingView alert JSON.
            Signals respect your bot mode (Practice or Live), sizing limits, and open positions.
          </p>
        </div>
        <Toggle
          checked={overview.enabled}
          disabled={pending}
          onClick={toggleEnabled}
          label="Enable TradingView webhook"
        />
      </div>

      <div className="space-y-3 rounded-lg border border-line bg-inset p-3.5 text-xs">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-wider text-faint">
            Webhook URL
          </div>
          <div className="mt-1 flex items-center gap-2">
            <code className="flex-1 truncate rounded bg-white/[0.04] px-2.5 py-1.5 font-mono text-[11px] text-fg">
              {endpointUrl}
            </code>
            <button
              type="button"
              onClick={() => copy(endpointUrl, "Webhook URL")}
              className="rounded-md bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-dim hover:bg-white/10 hover:text-fg"
            >
              Copy URL
            </button>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-wider text-faint">
              Secret token
            </span>
            <button
              type="button"
              onClick={() => setShowToken((s) => !s)}
              className="font-mono text-[10px] text-accent hover:underline"
            >
              {showToken ? "Hide token" : "Reveal token"}
            </button>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <code className="flex-1 truncate rounded bg-white/[0.04] px-2.5 py-1.5 font-mono text-[11px] text-fg">
              {showToken ? overview.token : maskedToken}
            </code>
            <button
              type="button"
              onClick={() => copy(overview.token, "Webhook token")}
              className="rounded-md bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-dim hover:bg-white/10 hover:text-fg"
            >
              Copy token
            </button>
            {!confirmRotate ? (
              <button
                type="button"
                disabled={pending}
                onClick={() => setConfirmRotate(true)}
                className="rounded-md bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-muted hover:bg-white/10 hover:text-fg"
              >
                Rotate
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={pending}
                  onClick={rotate}
                  className="rounded-md bg-warn/20 px-2.5 py-1.5 text-[11px] font-medium text-warn hover:bg-warn/30"
                >
                  Confirm rotate
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmRotate(false)}
                  className="px-2 py-1 text-[11px] text-faint hover:text-fg"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-wider text-faint">
              Alert message payload (JSON)
            </span>
            <button
              type="button"
              onClick={() => copy(samplePayload, "Sample JSON payload")}
              className="font-mono text-[10px] text-accent hover:underline"
            >
              Copy JSON
            </button>
          </div>
          <pre className="mt-1 overflow-x-auto rounded bg-black/30 p-2.5 font-mono text-[11px] leading-relaxed text-dim">
            {samplePayload}
          </pre>
        </div>
      </div>

      {overview.recentSignals.length > 0 && (
        <div>
          <div className="mb-2 font-mono text-[10px] uppercase tracking-wider text-faint">
            Recent webhook deliveries
          </div>
          <div className="divide-y divide-line rounded-lg border border-line bg-inset/60">
            {overview.recentSignals.slice(0, 6).map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={[
                      "rounded-sm px-1.5 py-0.5 font-mono text-[10px] uppercase",
                      s.action === "buy"
                        ? "bg-gain/15 text-gain"
                        : "bg-loss/15 text-loss",
                    ].join(" ")}
                  >
                    {s.action}
                  </span>
                  <span className="font-mono text-fg">{s.market}</span>
                  {s.note && (
                    <span className="max-w-[160px] truncate text-faint">
                      {s.note}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 font-mono text-[10px]">
                  <span
                    className={
                      s.status === "executed"
                        ? "text-gain"
                        : s.status === "failed"
                          ? "text-loss"
                          : "text-warn"
                    }
                    title={s.error ?? undefined}
                  >
                    {s.status}
                  </span>
                  <span className="text-faint">
                    {new Date(s.created_at * 1000).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                      day: "2-digit",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
