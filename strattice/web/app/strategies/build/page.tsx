import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Strategy Builder",
};
import * as q from "@/lib/queries";
import { StrategyBuilder } from "@/components/StrategyBuilder";
import { Term } from "@/components/Term";
import { isPricingEnforced, isProTier } from "@/lib/pricing";

export const dynamic = "force-dynamic";

export default async function BuildStrategyPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");
  const [creds, tier] = await Promise.all([
    q.credentialsLinked(user.id),
    q.effectiveTier(user.id),
  ]);
  const pro = isProTier(tier.name);
  const enforced = isPricingEnforced();

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/strategies"
          className="font-mono text-[11px] text-muted underline-offset-2 hover:text-fg hover:underline"
        >
          ← Strategies
        </Link>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight">
          Build your own strategy
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Stack <Term k="signal">entry rules</Term> on each{" "}
          <Term k="candlestick">daily bar</Term> and preview across four{" "}
          <Term k="backtest">history windows</Term>.{" "}
          <Link
            href="/strategies#learn"
            className="text-accent underline-offset-2 hover:underline"
          >
            Glossary →
          </Link>
        </p>
      </div>

      {!pro && !enforced && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/25 bg-accent/5 px-4 py-2.5 text-xs text-muted">
          <span>
            Free through December · Pro required from 1 Jan 2027 (early-access users get 1 year free).
          </span>
          <Link
            href="/billing"
            className="font-mono text-[11px] font-medium text-accent underline-offset-2 hover:underline"
          >
            Plans →
          </Link>
        </div>
      )}

      {enforced && !pro ? (
        <section className="card p-6">
          <h2 className="font-display text-lg font-semibold tracking-tight text-fg">
            Upgrade to Pro to build custom strategies
          </h2>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
            Free accounts include 2 starter templates (Bollinger Breakout and
            Donchian Trend) in Practice Mode. Upgrade to Strattice Pro to unlock
            the Custom Strategy Builder, all 6 templates + AI Forecast,
            unlimited active strategies, and Real Money trading.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Link
              href="/billing"
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hi"
            >
              Upgrade to Pro · ₹199/mo
            </Link>
            <Link
              href="/strategies"
              className="text-sm text-muted underline-offset-2 hover:text-fg hover:underline"
            >
              Back to starter templates
            </Link>
          </div>
        </section>
      ) : (
        <StrategyBuilder exchange={creds.exchange} />
      )}
    </div>
  );
}
