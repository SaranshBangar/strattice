import Link from "next/link";
import type { AdminBillingDiagnostics as BillingDiag } from "@/lib/queries";

function fmtIst(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AdminBillingDiagnostics({
  diag,
}: {
  diag: BillingDiag;
}) {
  return (
    <section className="card p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
            Billing &amp; Cashfree diagnostics
          </h3>
          <p className="mt-0.5 text-xs text-muted">
            Upcoming Pro expiries (next 7 days), recent checkouts, and incoming Cashfree webhooks.
          </p>
        </div>
        {diag.expiringSoon.length > 0 && (
          <Link
            href="/admin?filter=expiring_7d"
            className="rounded-md bg-warn/15 px-2.5 py-1 font-mono text-[11px] font-medium text-warn hover:bg-warn/25"
          >
            {diag.expiringSoon.length} expiring within 7d →
          </Link>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="overflow-hidden rounded-lg border border-line bg-inset">
          <div className="border-b border-line bg-white/[0.03] px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-faint">
            Recent Cashfree checkouts ({diag.checkouts.length})
          </div>
          {diag.checkouts.length === 0 ? (
            <div className="px-3 py-4 text-xs text-faint">
              No checkout attempts yet.
            </div>
          ) : (
            <div className="max-h-64 divide-y divide-line overflow-y-auto">
              {diag.checkouts.map((c) => (
                <div
                  key={c.cashfree_sub_id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11px] text-fg">
                      {c.email ?? c.user_id}
                    </div>
                    <div className="font-mono text-[10px] text-faint">
                      {c.tier}
                      {c.expected_amount_inr != null
                        ? ` · ₹${c.expected_amount_inr}`
                        : ""}
                      {c.coupon_code ? ` · coupon:${c.coupon_code}` : ""}
                      {c.referral_code ? ` · ref:${c.referral_code}` : ""}
                    </div>
                  </div>
                  <div className="text-right font-mono text-[10px]">
                    <span
                      className={
                        c.status === "active"
                          ? "text-gain"
                          : c.status === "pending"
                            ? "text-warn"
                            : "text-loss"
                      }
                    >
                      {c.status}
                    </span>
                    <div className="text-faint">{c.created_at.slice(0, 16)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="overflow-hidden rounded-lg border border-line bg-inset">
          <div className="border-b border-line bg-white/[0.03] px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-faint">
            Recent webhook events ({diag.events.length})
          </div>
          {diag.events.length === 0 ? (
            <div className="px-3 py-4 text-xs text-faint">
              No Cashfree webhook events recorded yet.
            </div>
          ) : (
            <div className="max-h-64 divide-y divide-line overflow-y-auto">
              {diag.events.map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11px] text-fg">
                      {ev.type}
                    </div>
                    <div className="truncate font-mono text-[10px] text-faint">
                      {ev.email ?? ev.user_id ?? "unmatched user"}
                    </div>
                  </div>
                  <div className="text-right font-mono text-[10px]">
                    <span className={ev.processed_at ? "text-gain" : "text-warn"}>
                      {ev.processed_at ? "processed" : "claimed/pending"}
                    </span>
                    <div className="text-faint">{ev.ts.slice(0, 16)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {diag.expiringSoon.length > 0 && (
        <div className="rounded-lg border border-warn/25 bg-warn/5 p-3">
          <div className="mb-2 font-mono text-[10px] uppercase tracking-wider text-warn">
            Pro passes expiring in next 7 days
          </div>
          <div className="flex flex-wrap gap-2">
            {diag.expiringSoon.map((u) => (
              <span
                key={u.user_id}
                className="rounded border border-line bg-panel px-2.5 py-1 font-mono text-[11px] text-dim"
              >
                {u.email} ({u.tier}) · ends {fmtIst(u.period_end)}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
