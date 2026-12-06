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
        <div className="mt-1 flex flex-wrap items-center gap-2.5">
          <h1 className="font-display text-2xl font-semibold tracking-tight">
            Build your own strategy
          </h1>
          <span className="rounded-sm bg-accent/15 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-accent">
            Pro feature
          </span>
        </div>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Stack <Term k="signal">entry conditions</Term> - all must be true on
          the same <Term k="candlestick">bar</Term> to buy - and set the exits.
          Every change re-simulates instantly on live market data and across
          four <Term k="backtest">history windows</Term>, and your{" "}
          <Term k="strategy">strategy</Term> runs on the same risk-managed
          engine as the stock templates.{" "}
          <Link
            href="/strategies#learn"
            className="text-accent underline-offset-2 hover:underline"
          >
            Browse indicator glossary →
          </Link>
        </p>
      </div>

      {!pro && !enforced && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/25 bg-accent/5 px-4 py-3 text-xs text-muted">
          <span>
            <span className="font-semibold text-fg">
              Free through December:
            </span>{" "}
            Custom Strategy Builder moves to Strattice Pro on 1 January 2027
            (₹199/mo or ₹1,499/yr). Early-access users receive 1 year of Pro free.
          </span>
          <Link
            href="/billing"
            className="font-mono text-[11px] font-medium text-accent underline-offset-2 hover:underline"
          >
            View plans →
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
            the Custom Strategy Builder, all 8 templates, unlimited active
            strategies, and Real Money trading.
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
