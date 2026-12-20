import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Strategies",
};
import * as q from "@/lib/queries";
import { StrategyManager } from "@/components/StrategyManager";
import { StrategyQuiz } from "@/components/StrategyQuiz";

export const dynamic = "force-dynamic";

export default async function StrategiesPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");

  const [strategies, breakdown, allowShorting, creds] = await Promise.all([
    q.listStrategies(user.id),
    q.strategyBreakdown(user.id),
    q.getAllowShorting(user.id),
    q.credentialsLinked(user.id),
  ]);

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight">
          Strategies
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/glossary"
            className="rounded-md bg-white/5 px-3 py-1 font-mono text-xs text-accent transition-colors hover:bg-white/10"
          >
            Glossary →
          </Link>
          <span className="rounded-md bg-white/5 px-3 py-1 font-mono text-xs text-muted">
            100 trades/day
          </span>
        </div>
      </div>
      {strategies.length === 0 && (
        <section>
          <p className="mb-3 text-sm text-muted">
            First time picking a strategy? Answer five quick questions and
            we&rsquo;ll point you at a template that fits your temperament.
          </p>
          <StrategyQuiz />
        </section>
      )}
      <div id="strategy-picker" className="scroll-mt-20">
        <StrategyManager
          strategies={strategies}
          breakdown={breakdown}
          allowShorting={allowShorting}
          exchange={creds.exchange}
        />
      </div>
    </div>
  );
}
