import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Billing",
};
import * as q from "@/lib/queries";
import {
  evaluatePromoForUser,
  getUserReferralSummary,
} from "@/lib/coupon-queries";
import { isValidPromoCodeFormat, normalizePromoCode } from "@/lib/coupons";
import {
  isCheckoutEnabled,
  isPricingEnforced,
  isProTier,
} from "@/lib/pricing";
import { CancelSubscription } from "@/components/CancelSubscription";
import { ProPlanCards } from "@/components/ProPlanCards";
import { ReferralCard } from "@/components/ReferralCard";
import { bindReferralCookieIfPresent } from "@/lib/referral-cookie";

export const dynamic = "force-dynamic";

const COMPARISON_ROWS: {
  feature: string;
  free: string | boolean;
  pro: string | boolean;
}[] = [
  { feature: "Practice Mode (virtual ₹1,000 / $100 book)", free: true, pro: true },
  { feature: "Zero-key start (test before linking exchange)", free: true, pro: true },
  { feature: "Live market regime & signal radar", free: true, pro: true },
  { feature: "Full dashboard, win-rate & CSV export", free: true, pro: true },
  { feature: "Proven starter strategies (Bollinger & Donchian)", free: true, pro: true },
  { feature: "Active strategy slots", free: "1 active", pro: "Unlimited" },
  { feature: "Real Money live trading (CoinDCX & Binance)", free: false, pro: true },
  { feature: "All 6 strategy templates (Grid, Smart DCA, Rebalance, Momentum)", free: false, pro: true },
  { feature: "AI Forecast & Custom Strategy Builder", free: false, pro: true },
  { feature: "TradingView Webhook execution", free: false, pro: true },
  { feature: "India VDA Schedule & 1% TDS tax report", free: false, pro: true },
];

export default async function BillingPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");

  await bindReferralCookieIfPresent({ id: user.id, email: user.email });

  const [cookieStore, sub, referralSummary] = await Promise.all([
    cookies(),
    q.getSubscription(user.id),
    getUserReferralSummary(user.id).catch(() => null),
  ]);
  const tier = q.resolveEffectiveTier(sub);
  const pro = isProTier(tier.name);
  const enforced = isPricingEnforced();
  const checkoutEnabled = isCheckoutEnabled();

  const rawCookieRef = normalizePromoCode(
    cookieStore.get("strattice_ref")?.value ?? "",
  );
  const validCookieRef = isValidPromoCodeFormat(rawCookieRef)
    ? rawCookieRef
    : null;
  const candidatePromo =
    referralSummary?.pendingFriendReferralCode ?? validCookieRef;
  const initialPromoPreview =
    checkoutEnabled && candidatePromo
      ? await evaluatePromoForUser({
          userId: user.id,
          userEmail: user.email,
          planId: "pro_yearly",
          rawCode: candidatePromo,
        }).catch(() => null)
      : null;
  const initialPromoCode =
    initialPromoPreview && initialPromoPreview.ok ? initialPromoPreview.code : null;
  const appOrigin = (
    process.env.BETTER_AUTH_URL || "https://www.strattice.in"
  ).replace(/\/+$/, "");

  const canCancel =
    !!sub?.cashfree_sub_id &&
    (sub.status === "active" ||
      sub.status === "pending" ||
      sub.status === "past_due");

  const validUntil =
    sub?.period_end && sub.period_end > 0
      ? new Date(sub.period_end * 1000).toLocaleDateString("en-IN", {
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone: "Asia/Kolkata",
        })
      : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <h1 className="font-display text-2xl font-semibold tracking-tight">
        Plans &amp; Billing
      </h1>

      <section className="overflow-hidden card">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
          {pro ? (
            <span className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-gain">
              <span className="h-1.5 w-1.5 rounded-[1px] bg-gain" />
              Active · Pro
            </span>
          ) : !enforced ? (
            <span className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-accent">
              <span className="h-1.5 w-1.5 rounded-[1px] bg-accent" />
              December Preview · Enforces 1 Jan 2027
            </span>
          ) : (
            <span className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
              <span className="h-1.5 w-1.5 rounded-[1px] bg-muted" />
              Free · Practice Mode
            </span>
          )}
          <span className="font-mono text-[11px] text-muted">
            {pro
              ? validUntil
                ? `Valid until ${validUntil}`
                : "Pro active"
              : enforced
                ? "₹0 / mo"
                : "₹0 through Dec 2026"}
          </span>
        </div>

        <div className="p-5">
          <h2 className="font-display text-lg font-semibold tracking-tight text-fg">
            {pro
              ? "Strattice Pro is active."
              : !enforced
                ? "Everything is unlocked through December."
                : "You are on the Free plan."}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            {pro
              ? "Live trading, all 6 templates + AI Forecast, the Custom Builder, and unlimited active strategies are enabled."
              : !enforced
                ? "Paid limits start on 1 January 2027. Early-access accounts receive 1 year of Pro free through 1 Jan 2028."
                : "Free accounts run Practice Mode with Bollinger Breakout, Donchian Trend, and 1 active strategy."}
          </p>

          <div className="mt-5 overflow-x-auto rounded-lg border border-line bg-inset">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-line bg-white/[0.03]">
                  <th className="px-4 py-3 font-mono text-[11px] uppercase tracking-wider text-faint">
                    Feature
                  </th>
                  <th className="px-4 py-3 text-center font-display text-sm font-semibold text-fg">
                    Free
                    <span className="mt-0.5 block font-mono text-[11px] font-normal text-muted">
                      ₹0 / mo
                    </span>
                  </th>
                  <th className="bg-accent/10 px-4 py-3 text-center font-display text-sm font-semibold text-fg">
                    Pro
                    <span className="mt-0.5 block font-mono text-[11px] font-normal text-accent">
                      From ₹125 / mo
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {COMPARISON_ROWS.map((row) => {
                  const renderCell = (val: string | boolean, highlight = false) => {
                    if (typeof val === "string") {
                      return (
                        <span
                          className={`font-mono text-xs font-semibold ${highlight ? "text-accent" : "text-dim"}`}
                        >
                          {val}
                        </span>
                      );
                    }
                    return val ? (
                      <span
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-gain/15 font-mono text-xs font-bold text-gain"
                        aria-label="Included"
                      >
                        ✓
                      </span>
                    ) : (
                      <span
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-loss/10 font-mono text-xs font-bold text-loss/80"
                        aria-label="Not included"
                      >
                        ✗
                      </span>
                    );
                  };
                  return (
                    <tr key={row.feature} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5 text-dim">{row.feature}</td>
                      <td className="px-4 py-2.5 text-center">
                        {renderCell(row.free)}
                      </td>
                      <td className="bg-accent/[0.04] px-4 py-2.5 text-center">
                        {renderCell(row.pro, true)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Link
              href="/strategies"
              className="inline-flex rounded-md bg-white/5 px-4 py-2 text-sm font-medium text-fg transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Browse strategies
            </Link>
            <Link
              href="/account"
              className="inline-flex rounded-md bg-white/5 px-4 py-2 text-sm font-medium text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Account &amp; bot controls
            </Link>
          </div>
        </div>
      </section>

      <ProPlanCards
        checkoutEnabled={checkoutEnabled}
        isPro={pro}
        pricingEnforced={enforced}
        initialPromoCode={initialPromoCode}
        initialPromoPreview={initialPromoPreview}
      />

      {referralSummary && (
        <ReferralCard summary={referralSummary} origin={appOrigin} />
      )}

      {canCancel && (
        <section className="card p-6">
          <h2 className="font-display text-sm font-semibold tracking-tight text-dim">
            Recurring subscription
          </h2>
          <p className="mt-2 text-sm text-muted">
            You have a{" "}
            <span className="font-medium capitalize text-fg">{sub!.tier}</span>{" "}
            subscription ({sub!.status})
            {sub!.period_end && sub!.status !== "pending"
              ? ` · renews ${new Date(sub!.period_end * 1000).toISOString().slice(0, 10)}`
              : ""}
            . Cancelling stops future auto-debits while keeping Pro access until
            the end of your paid period.
          </p>
          <div className="mt-4">
            <CancelSubscription />
          </div>
        </section>
      )}

      <p className="text-xs text-faint">
        Your trading capital always stays in your own exchange account (CoinDCX
        or Binance) · Strattice never holds funds.
      </p>
    </div>
  );
}
