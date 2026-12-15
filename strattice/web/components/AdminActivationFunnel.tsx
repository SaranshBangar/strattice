import Link from "next/link";
import type { AdminActivationFunnel as FunnelData } from "@/lib/queries";

export function AdminActivationFunnel({ funnel }: { funnel: FunnelData }) {
  const base = Math.max(1, funnel.signedUp);
  const steps: Array<{
    label: string;
    count: number;
    href?: string;
    tone?: "default" | "accent" | "gain" | "warn";
  }> = [
    { label: "Signed up", count: funnel.signedUp, href: "/admin" },
    { label: "Verified", count: funnel.verified, href: "/admin" },
    { label: "Keys linked", count: funnel.keysLinked, href: "/admin" },
    { label: "Strategy added", count: funnel.strategyAdded, href: "/admin" },
    {
      label: "Bot ON",
      count: funnel.botActive,
      href: "/admin?filter=active",
      tone: "accent",
    },
    {
      label: "Live trading",
      count: funnel.botLive,
      href: "/admin?filter=live",
      tone: "warn",
    },
    {
      label: "Paying Pro",
      count: funnel.paying,
      href: "/admin",
      tone: "gain",
    },
  ];

  return (
    <section className="card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-sm font-semibold tracking-tight text-dim">
          User activation funnel
        </h3>
        <span className="font-mono text-[11px] text-faint">
          Overall paid conversion:{" "}
          {funnel.signedUp > 0
            ? `${((funnel.paying / funnel.signedUp) * 100).toFixed(1)}%`
            : "0%"}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
        {steps.map((s, idx) => {
          const pct = funnel.signedUp > 0 ? Math.round((s.count / base) * 100) : 0;
          const prev = idx > 0 ? steps[idx - 1].count : s.count;
          const stepPct =
            idx > 0 && prev > 0 ? Math.round((s.count / prev) * 100) : 100;
          const barColor =
            s.tone === "gain"
              ? "bg-gain"
              : s.tone === "warn"
                ? "bg-warn"
                : s.tone === "accent"
                  ? "bg-accent"
                  : "bg-fg/60";
          return (
            <Link
              key={s.label}
              href={s.href ?? "/admin"}
              className="group rounded-lg border border-line bg-inset p-3 transition-colors hover:border-accent/40 hover:bg-white/[0.03]"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-mono text-[10px] uppercase tracking-wider text-faint group-hover:text-dim">
                  {s.label}
                </span>
                <span className="font-mono text-[10px] text-faint">
                  {pct}%
                </span>
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-fg">
                {s.count}
              </div>
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/5">
                <div
                  className={`h-full rounded-full ${barColor}`}
                  style={{ width: `${Math.min(100, Math.max(pct > 0 ? 4 : 0, pct))}%` }}
                />
              </div>
              {idx > 0 && (
                <div className="mt-1 font-mono text-[10px] text-faint">
                  {stepPct}% of prev
                </div>
              )}
            </Link>
          );
        })}
      </div>
    </section>
  );
}
