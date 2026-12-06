import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Billing",
};
import * as q from "@/lib/queries";
import {
  bindReferralFromCookie,
  evaluatePromoForUser,
  getUserReferralSummary,
} from "@/lib/coupon-queries";
import {
  isCheckoutEnabled,
  isPricingEnforced,
  isProTier,
} from "@/lib/pricing";
import { CancelSubscription } from "@/components/CancelSubscription";
import { ProPlanCards } from "@/components/ProPlanCards";
import { ReferralCard } from "@/components/ReferralCard";

export const dynamic = "force-dynamic";

export default async function BillingPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");

  const [cookieStore, reqHeaders] = await Promise.all([cookies(), headers()]);
  const refCookie = cookieStore.get("strattice_ref")?.value ?? "";
  if (refCookie) {
    const rawIp =
      reqHeaders.get("x-vercel-forwarded-for")?.split(",")[0].trim() ??
      reqHeaders.get("cf-connecting-ip")?.trim() ??
      reqHeaders.get("x-real-ip")?.trim() ??
      reqHeaders.get("x-forwarded-for")?.split(",")[0].trim() ??
      null;
    await bindReferralFromCookie({
      userId: user.id,
      userEmail: user.email,
      rawCode: refCookie,
      rawIp,
    }).catch(() => {});
  }

  const [tier, sub, referralSummary] = await Promise.all([
    q.effectiveTier(user.id),
    q.getSubscription(user.id),
    getUserReferralSummary(user.id).catch(() => null),
  ]);
  const pro = isProTier(tier.name);
  const enforced = isPricingEnforced();
  const checkoutEnabled = isCheckoutEnabled();

  const initialPromoCode =
    checkoutEnabled && referralSummary?.pendingFriendReferralCode
      ? referralSummary.pendingFriendReferralCode
      : null;
  const initialPromoPreview = initialPromoCode
    ? await evaluatePromoForUser({
        userId: user.id,
        userEmail: user.email,
        planId: "pro_yearly",
        rawCode: initialPromoCode,
      }).catch(() => null)
    : null;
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

          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-white/10 bg-inset p-4">
              <div className="flex items-center justify-between">
                <span className="font-display text-sm font-semibold text-fg">
                  Free
                </span>
                <span className="font-mono text-xs text-muted">₹0 / mo</span>
              </div>
              <ul className="mt-3 space-y-1.5 text-xs text-muted">
                <li>• Practice Mode (virtual paper trading)</li>
                <li>• 2 starter templates (Bollinger &amp; Donchian)</li>
                <li>• 1 active strategy slot</li>
                <li>• Full analytics dashboard &amp; CSV export</li>
              </ul>
            </div>

            <div className="rounded-lg border border-accent/35 bg-accent/5 p-4">
              <div className="flex items-center justify-between">
                <span className="font-display text-sm font-semibold text-fg">
                  Pro
                </span>
                <span className="font-mono text-xs text-accent">
                  ₹199/mo · ₹999/6m · ₹1,499/yr
                </span>
              </div>
              <ul className="mt-3 space-y-1.5 text-xs text-dim">
                <li>• Real Money live execution (CoinDCX &amp; Binance)</li>
                <li>• All 6 strategy templates + AI Forecast</li>
                <li>• Custom Strategy Builder with live backtests</li>
                <li>• Unlimited active strategies across markets</li>
              </ul>
            </div>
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
