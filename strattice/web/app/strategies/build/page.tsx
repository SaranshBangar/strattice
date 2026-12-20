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

export const dynamic = "force-dynamic";

export default async function BuildStrategyPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");
  const creds = await q.credentialsLinked(user.id);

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

      <StrategyBuilder exchange={creds.exchange} />
    </div>
  );
}
