import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Account",
};
import * as q from "@/lib/queries";
import { BotControls } from "@/components/BotControls";
import { CredentialsForm } from "@/components/CredentialsForm";
import { QuickStartButton } from "@/components/QuickStartButton";
import { TourButton } from "@/components/TourButton";
import { GUARDRAILS } from "@/lib/risk";
import { EXCHANGE_META } from "@/lib/exchanges";
import { isPricingEnforced, isProTier } from "@/lib/pricing";
import { GlossaryText } from "@/components/GlossaryText";
import { bindReferralCookieIfPresent } from "@/lib/referral-cookie";

export const dynamic = "force-dynamic";

// What happens to a key after it's submitted - shown beside the form so the
// answer is on screen at the exact moment someone is deciding whether to paste it.
const KEY_FACTS: [string, string][] = [
  ["storage", "Encrypted at rest; secret is never displayed again."],
  ["scope", "Spot trading and balances only. Keep withdrawals disabled."],
  ["revocation", "Delete the key on your exchange anytime to disconnect immediately."],
];

export default async function AccountPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");

  const [creds, bot, strategies, tier] = await Promise.all([
    q.credentialsLinked(user.id),
    q.getBotState(user.id),
    q.listStrategies(user.id),
    q.effectiveTier(user.id),
    bindReferralCookieIfPresent({ id: user.id, email: user.email }),
  ]);
  const enabledStrategies = strategies.filter((s) => s.enabled).length;
  const pro = isProTier(tier.name);
  const enforced = isPricingEnforced();
  const hasCredError = /api key|credential|unreadable|re-save/i.test(
    bot.last_error ?? "",
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">
            Account
          </h1>
          <p className="mt-0.5 font-mono text-[11px] text-faint">
            {user.email}
          </p>
        </div>
        <TourButton label="Replay walkthrough" />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_300px]">
        <div className="space-y-6">
          <section className="card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold tracking-tight text-dim">
                Step 1 · Connect your exchange
              </h2>
              {creds.linked &&
                (hasCredError ? (
                  <span className="rounded-sm bg-warn/15 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-warn">
                    Action needed
                  </span>
                ) : (
                  <span className="rounded-sm bg-gain/15 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-gain">
                    Done
                  </span>
                ))}
            </div>
            <p className="mt-1 text-xs text-muted">
              CoinDCX (INR) or Binance (USDT).
            </p>

            {hasCredError && (
              <p className="mt-3 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-sm text-warn">
                {bot.last_error}
              </p>
            )}

            {creds.linked && !hasCredError && (
              <p className="mt-3 flex items-center gap-2 rounded-md border border-gain/30 bg-gain/10 px-3 py-2 text-sm text-gain">
                <svg
                  viewBox="0 0 20 20"
                  className="h-4 w-4 shrink-0"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    fillRule="evenodd"
                    d="M16.7 5.3a1 1 0 0 1 0 1.4l-7.5 7.5a1 1 0 0 1-1.4 0l-3.5-3.5a1 1 0 1 1 1.4-1.4l2.8 2.79 6.8-6.79a1 1 0 0 1 1.4 0Z"
                    clipRule="evenodd"
                  />
                </svg>
                Linked to {EXCHANGE_META[creds.exchange].label} ({creds.label}) ·
                trading {EXCHANGE_META[creds.exchange].quote} pairs.
              </p>
            )}


            <CredentialsForm linked={creds.linked} exchange={creds.exchange} />
          </section>

          {(!bot.active || enabledStrategies === 0) && (
            <section className="card border border-accent/30 bg-accent/5 p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
                    Ready to start practicing in 1 click
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    {enabledStrategies === 0
                      ? "We'll add a proven Bitcoin starter strategy and turn your bot ON using virtual money, with zero real funds at risk."
                      : "Your strategy is ready. Turn your Practice Mode bot ON and watch live virtual trades on your Dashboard."}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <QuickStartButton hasStrategies={enabledStrategies > 0} />
                  <Link
                    href="/strategies"
                    className="text-xs font-medium text-accent underline-offset-2 hover:underline"
                  >
                    Pick strategies myself →
                  </Link>
                </div>
              </div>
            </section>
          )}

          <BotControls
            initial={{ active: !!bot.active, live: !!bot.live }}
            linked={creds.linked}
            enabledStrategies={enabledStrategies}
            exchangeLabel={EXCHANGE_META[creds.exchange].label}
            isPro={pro}
            pricingEnforced={enforced}
          />
        </div>

        <aside className="space-y-6">
          <div className="overflow-hidden card">
            <div className="bg-white/[0.03] px-4 py-2.5">
              <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-faint">
                How your keys stay safe
              </span>
            </div>
            <dl>
              {KEY_FACTS.map(([k, v]) => (
                <div key={k} className="px-4 py-3">
                  <dt className="font-mono text-[10px] uppercase tracking-[0.15em] text-faint">
                    {k}
                  </dt>
                  <dd className="mt-1 text-xs leading-relaxed text-dim">
                    <GlossaryText text={v} />
                  </dd>
                </div>
              ))}
            </dl>
            <p className="bg-white/[0.03] px-4 py-2.5 font-mono text-[11px] leading-relaxed text-faint">
              Turning the bot off stops new trades within a minute; any open
              trade is still safely managed until it closes.
            </p>
          </div>

          {/* The risk limits the engine actually enforces - real numbers, on the same
              page as the switch that arms them. */}
          <div className="overflow-hidden card">
            <div className="bg-white/[0.03] px-4 py-2.5">
              <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-faint">
                Built-in safety limits
              </span>
            </div>
            <dl>
              {GUARDRAILS.map(([k, v]) => (
                <div key={k} className="px-4 py-3">
                  <dt className="font-mono text-[10px] uppercase tracking-[0.15em] text-faint">
                    {k}
                  </dt>
                  <dd className="mt-1 text-xs leading-relaxed text-dim">
                    <GlossaryText text={v} />
                  </dd>
                </div>
              ))}
            </dl>
            <p className="bg-white/[0.03] px-4 py-2.5 font-mono text-[11px] leading-relaxed text-faint">
              Checked automatically before every trade, so you don&apos;t need to
              remember to turn them on.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
