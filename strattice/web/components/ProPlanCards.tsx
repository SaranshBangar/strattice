"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  PRO_PLANS,
  PRO_PLAN_ORDER,
  type ProPlanId,
} from "@/lib/pricing";
import { startProCheckoutAction } from "@/app/actions";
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
}: {
  checkoutEnabled: boolean;
  isPro: boolean;
  pricingEnforced: boolean;
}) {
  const toast = useToast();
  const router = useRouter();
  const [selected, setSelected] = useState<ProPlanId>("pro_yearly");
  const [phone, setPhone] = useState("");
  const [pending, start] = useTransition();

  function startCheckout() {
    const cleanPhone = phone.replace(/\D/g, "");
    if (!/^\d{10}$/.test(cleanPhone)) {
      toast("Enter a 10-digit Indian mobile number for Cashfree receipt.", "error");
      return;
    }
    start(async () => {
      try {
        const res = await startProCheckoutAction(selected, cleanPhone);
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
              onClick={() => setSelected(id)}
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
        <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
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
          <button
            type="button"
            disabled={pending}
            onClick={startCheckout}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-accent px-5 py-2.5 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
          >
            {pending && <Spinner className="h-4 w-4" />}
            {isPro
              ? `Extend with ${PRO_PLANS[selected].label} (₹${PRO_PLANS[selected].priceInr.toLocaleString("en-IN")})`
              : `Upgrade to Pro · ₹${PRO_PLANS[selected].priceInr.toLocaleString("en-IN")}`}
          </button>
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
