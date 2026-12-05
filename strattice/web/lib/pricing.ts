// Single source of truth for Strattice's New Year pricing & December preview rollout.
// Keep isomorphic (no "server-only") so Client components and Vitest can import it directly.

// Pricing takes effect on 1 Jan 2027 00:00:00 IST.
export const PRO_LAUNCH_AT_ISO = "2027-01-01T00:00:00+05:30";
export const PRO_LAUNCH_UNIX = Math.floor(Date.parse(PRO_LAUNCH_AT_ISO) / 1000);

// Existing early-access users receive 1 year of Founding Pro free until 1 Jan 2028 IST.
export const FOUNDING_PRO_UNTIL_ISO = "2028-01-01T00:00:00+05:30";
export const FOUNDING_PRO_UNTIL_UNIX = Math.floor(
  Date.parse(FOUNDING_PRO_UNTIL_ISO) / 1000,
);

// Free tier limits (enforced once isPricingEnforced() becomes true):
// 2 proven starter templates, max 1 active strategy, Practice Mode only.
export const FREE_STARTER_TEMPLATES = ["bb_breakout", "donchian_trend"] as const;
export const FREE_MAX_ACTIVE = 1;

export type ProPlanId = "pro_monthly" | "pro_6m" | "pro_yearly";

export interface ProPlanSpec {
  id: ProPlanId;
  label: string;
  priceInr: number;
  perMonthInr: number;
  billingType: "subscription" | "order";
  durationDays: number;
  cadenceLabel: string;
  badge?: string;
  billingNote: string;
}

export const PRO_PLAN_ORDER: ProPlanId[] = [
  "pro_monthly",
  "pro_6m",
  "pro_yearly",
];

export const PRO_PLANS: Record<ProPlanId, ProPlanSpec> = {
  pro_monthly: {
    id: "pro_monthly",
    label: "Monthly",
    priceInr: 199,
    perMonthInr: 199,
    billingType: "subscription",
    durationDays: 30,
    cadenceLabel: "/ month",
    billingNote: "Recurring UPI AutoPay or card · cancel anytime",
  },
  pro_6m: {
    id: "pro_6m",
    label: "6 Months",
    priceInr: 999,
    perMonthInr: 167,
    billingType: "order",
    durationDays: 180,
    cadenceLabel: "/ 6 months",
    badge: "Save 16%",
    billingNote: "One-time prepaid pass via UPI or card · no auto-debit",
  },
  pro_yearly: {
    id: "pro_yearly",
    label: "1 Year",
    priceInr: 1499,
    perMonthInr: 125,
    billingType: "order",
    durationDays: 365,
    cadenceLabel: "/ year",
    badge: "Best value · Save 37%",
    billingNote: "One-time prepaid pass via UPI or card · no auto-debit",
  },
};

export function isProPlanId(id: string): id is ProPlanId {
  return Object.hasOwn(PRO_PLANS, id);
}

/** Whether Free vs. Pro limits should be actively enforced.
 *  False throughout December 2026 so users get a 1-month soft preview; turns true
 *  automatically at 1 Jan 2027 00:00 IST (or immediately if BILLING_ENFORCE="true"). */
export function isPricingEnforced(nowMs = Date.now()): boolean {
  const override = process.env.BILLING_ENFORCE;
  if (override === "true") return true;
  if (override === "false") return false;
  return nowMs >= Date.parse(PRO_LAUNCH_AT_ISO);
}

/** Whether Cashfree checkout is ready to accept real payments on the server. */
export function isCheckoutEnabled(): boolean {
  return (
    process.env.PRICING_CHECKOUT_ENABLED === "true" &&
    Boolean(process.env.CASHFREE_APP_ID && process.env.CASHFREE_SECRET_KEY)
  );
}

export function isProTier(tierName: string): boolean {
  return tierName.trim().toLowerCase() !== "free";
}

export function isFreeStarterTemplate(template: string): boolean {
  return (FREE_STARTER_TEMPLATES as readonly string[]).includes(template);
}
