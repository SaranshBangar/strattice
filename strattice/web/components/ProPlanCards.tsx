"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  PRO_PLANS,
  PRO_PLAN_ORDER,
  type ProPlanId,
} from "@/lib/pricing";
import type { PromoPreviewResult } from "@/lib/coupons";
import { previewPromoCodeAction, startProCheckoutAction } from "@/app/actions";
import { useToast } from "@/components/Toast";
import { Spinner } from "@/components/Spinner";

declare global {
  interface Window {
    Cashfree?: (opts: { mode: "sandbox" | "production" }) => {
      checkout: (opts: {
        paymentSessionId: string;
        redirectTarget?: string;
      }) => Promise<{ error?: { message?: string }; redirect?: boolean }>;
      subscriptionsCheckout: (opts: {
        subsSessionId: string;
        redirectTarget?: string;
      }) => Promise<{ error?: { message?: string }; redirect?: boolean }>;
    };
  }
}

async function ensureCashfreeSdk(): Promise<NonNullable<Window["Cashfree"]>> {
  if (window.Cashfree) return window.Cashfree;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-cashfree-sdk="v3"]',
    );
    if (existing) {
      if (existing.dataset.loading === "1") {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener(
          "error",
          () => reject(new Error("Could not load Cashfree checkout.")),
          { once: true },
        );
        return;
      }
      // Remove stale or previously failed script tag so retries re-fetch cleanly.
      existing.remove();
    }
    const s = document.createElement("script");
    s.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
    s.async = true;
    s.dataset.cashfreeSdk = "v3";
    s.dataset.loading = "1";
    s.onload = () => {
      delete s.dataset.loading;
      resolve();
    };
    s.onerror = () => {
      s.remove();
      reject(new Error("Could not load Cashfree checkout."));
    };
    document.head.appendChild(s);
  });
  if (!window.Cashfree) throw new Error("Cashfree checkout is unavailable.");
  return window.Cashfree;
}

export function ProPlanCards({
  checkoutEnabled,
  isPro,
  pricingEnforced,
  initialPromoCode = null,
  initialPromoPreview = null,
}: {
  checkoutEnabled: boolean;
  isPro: boolean;
  pricingEnforced: boolean;
  initialPromoCode?: string | null;
  initialPromoPreview?: PromoPreviewResult | null;
}) {
  const toast = useToast();
  const router = useRouter();
  const [selected, setSelected] = useState<ProPlanId>("pro_yearly");
  const [phone, setPhone] = useState("");
  const [promoInput, setPromoInput] = useState(initialPromoCode ?? "");
  const [appliedPromo, setAppliedPromo] = useState<
    (PromoPreviewResult & { ok: true }) | null
  >(
    initialPromoPreview && initialPromoPreview.ok
      ? initialPromoPreview
      : null,
  );
  const [promoError, setPromoError] = useState<string | null>(null);
  const [checkingPromo, startPromo] = useTransition();
  const [pending, start] = useTransition();

  const activePromo =
    appliedPromo && appliedPromo.planId === selected ? appliedPromo : null;
  const planSpec = PRO_PLANS[selected];
  const payableInr = activePromo
    ? activePromo.finalAmountInr
    : planSpec.priceInr;
  const isFreeComp = Boolean(activePromo?.isFreeComp);

  function selectPlan(nextId: ProPlanId) {
    setSelected(nextId);
    if (!appliedPromo) return;
    const code = appliedPromo.code;
    startPromo(async () => {
      try {
        const res = await previewPromoCodeAction(nextId, code);
        if (res.ok) {
          setAppliedPromo(res);
          setPromoError(null);
        } else {
          setAppliedPromo(null);
          setPromoError(res.error);
        }
      } catch {
        setAppliedPromo(null);
      }
    });
  }

  function applyPromo() {
    const clean = promoInput.trim();
    if (!clean) {
      setPromoError("Enter a coupon or referral code.");
      return;
    }
    setPromoError(null);
    startPromo(async () => {
      try {
        const res = await previewPromoCodeAction(selected, clean);
        if (res.ok) {
          setPromoInput(res.code);
          setAppliedPromo(res);
          setPromoError(null);
        } else {
          setAppliedPromo(null);
          setPromoError(res.error);
        }
      } catch (e) {
        setAppliedPromo(null);
        setPromoError(
          e instanceof Error ? e.message : "Could not check code right now.",
        );
      }
    });
  }

  function removePromo() {
    setPromoInput("");
    setAppliedPromo(null);
    setPromoError(null);
  }

  function startCheckout() {
    const cleanPhone = phone.replace(/\D/g, "");
    if (!isFreeComp && !/^\d{10}$/.test(cleanPhone)) {
      toast("Enter a 10-digit Indian mobile number for Cashfree receipt.", "error");
      return;
    }
    start(async () => {
      try {
        const res = await startProCheckoutAction(
          selected,
          cleanPhone,
          activePromo?.code,
        );
        if (res.kind === "comped") {
          toast(`Pro activated for ${res.totalDays} days.`, "success");
          removePromo();
          router.refresh();
          return;
        }
        const cfFactory = await ensureCashfreeSdk();
        const cf = cfFactory({ mode: res.mode });
        let didRedirect = false;
        if (res.kind === "subscription") {
          const out = await cf.subscriptionsCheckout({
            subsSessionId: res.sessionId,
            redirectTarget: "_self",
          });
          if (out?.error?.message) throw new Error(out.error.message);
          didRedirect = Boolean(out?.redirect);
        } else {
          const out = await cf.checkout({
            paymentSessionId: res.sessionId,
            redirectTarget: "_self",
          });
          if (out?.error?.message) throw new Error(out.error.message);
          didRedirect = Boolean(out?.redirect);
        }
        if (!didRedirect) {
          router.refresh();
        }
      } catch (e) {
        toast(
          e instanceof Error && e.message
            ? e.message
            : "Could not start Cashfree checkout.",
          "error",
        );
      }
    });
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {PRO_PLAN_ORDER.map((id) => {
          const plan = PRO_PLANS[id];
          const active = selected === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => selectPlan(id)}
              aria-pressed={active}
              className={[
                "card flex flex-col justify-between p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                active
                  ? "border border-accent/60 bg-accent/10"
                  : "border border-transparent hover:bg-white/[0.03]",
              ].join(" ")}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs uppercase tracking-wider text-dim">
                    {plan.label}
                  </span>
                  {plan.badge && (
                    <span className="rounded-sm bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent">
                      {plan.badge}
                    </span>
                  )}
                </div>
                <div className="mt-3 flex items-baseline gap-1.5">
                  <span className="font-display text-2xl font-bold tracking-tight text-fg">
                    ₹{plan.priceInr.toLocaleString("en-IN")}
                  </span>
                  <span className="font-mono text-xs text-faint">
                    {plan.cadenceLabel}
                  </span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-gain">
                  ≈ ₹{plan.perMonthInr}/mo effective
                </div>
              </div>
              <p className="mt-4 text-[11px] leading-relaxed text-muted">
                {plan.billingNote}
              </p>
            </button>
          );
        })}
      </div>

      {checkoutEnabled ? (
        <div className="card space-y-4 p-4">
          <div className="flex flex-col gap-3 border-b border-white/5 pb-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex-1 space-y-1">
              <label
                htmlFor="promo-code"
                className="block text-xs font-medium text-dim"
              >
                Coupon or referral code
              </label>
              <div className="flex max-w-sm items-center gap-2">
                <input
                  id="promo-code"
                  type="text"
                  maxLength={32}
                  value={promoInput}
                  disabled={checkingPromo || pending}
                  onChange={(e) => {
                    setPromoInput(e.target.value.toUpperCase());
                    if (promoError) setPromoError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      applyPromo();
                    }
                  }}
                  placeholder="Enter code"
                  className="w-full rounded-md border border-line bg-inset px-3 py-1.5 font-mono text-xs uppercase text-fg placeholder-faint focus:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
                {activePromo ? (
                  <button
                    type="button"
                    onClick={removePromo}
                    disabled={checkingPromo || pending}
                    className="shrink-0 rounded-md bg-white/5 px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:bg-white/10 hover:text-fg"
                  >
                    Remove
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={applyPromo}
                    disabled={checkingPromo || pending || !promoInput.trim()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-white/10 px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-white/15 disabled:opacity-50"
                  >
                    {checkingPromo && <Spinner className="h-3 w-3" />}
                    Apply
                  </button>
                )}
              </div>
              {promoError && (
                <p className="text-xs text-loss">{promoError}</p>
              )}
            </div>

            {activePromo && (
              <div className="rounded-md border border-gain/25 bg-gain/10 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold text-gain">
                    {activePromo.code}
                  </span>
                  <span className="text-dim">{activePromo.benefitLabel}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
                  {activePromo.discountInr > 0 && (
                    <>
                      <span className="line-through">
                        ₹{activePromo.baseAmountInr.toLocaleString("en-IN")}
                      </span>
                      <span className="text-gain">
                        -₹{activePromo.discountInr.toLocaleString("en-IN")}
                      </span>
                    </>
                  )}
                  {activePromo.bonusDays > 0 && (
                    <span className="text-accent">
                      +{activePromo.bonusDays} bonus Pro days
                    </span>
                  )}
                  <span className="font-semibold text-fg">
                    Total: ₹{payableInr.toLocaleString("en-IN")}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            {!isFreeComp ? (
              <div className="flex-1 space-y-1">
                <label
                  htmlFor="cf-phone"
                  className="block text-xs font-medium text-dim"
                >
                  Mobile number (for UPI / Cashfree receipt)
                </label>
                <input
                  id="cf-phone"
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="9876543210"
                  className="w-full max-w-xs rounded-md border border-line bg-inset px-3 py-1.5 font-mono text-sm text-fg placeholder-faint focus:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
              </div>
            ) : (
              <div className="text-xs text-gain">
                100% covered by coupon{" "}
                <span className="font-mono font-semibold">
                  {activePromo?.code}
                </span>
                . No payment needed.
              </div>
            )}
            <button
              type="button"
              disabled={pending || checkingPromo}
              onClick={startCheckout}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-accent px-5 py-2.5 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
            >
              {pending && <Spinner className="h-4 w-4" />}
              {isFreeComp
                ? `Activate ${planSpec.label} free (100% off)`
                : isPro
                  ? `Extend with ${planSpec.label} (₹${payableInr.toLocaleString("en-IN")})`
                  : `Upgrade to Pro · ₹${payableInr.toLocaleString("en-IN")}`}
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-accent/25 bg-accent/5 px-4 py-3 text-xs leading-relaxed text-dim">
          {!pricingEnforced ? (
            <>
              <span className="font-semibold text-fg">
                December preview: everything is unlocked free through 31 Dec 2026.
              </span>{" "}
              Paid checkout opens on 1 January 2027, and early-access users keep{" "}
              <span className="font-semibold text-accent">1 full year of Pro free</span>{" "}
              through 1 Jan 2028.
            </>
          ) : (
            <>
              Cashfree checkout is currently being finalized by our team. Check
              back shortly or contact{" "}
              <a
                href="mailto:saranshbangad@gmail.com"
                className="text-accent underline underline-offset-2"
              >
                saranshbangad@gmail.com
              </a>{" "}
              for manual Pro activation.
            </>
          )}
        </div>
      )}
    </div>
  );
}
