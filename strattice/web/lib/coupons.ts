// Isomorphic domain rules, math, and formatting for Strattice coupons and referrals.
// Safe to import in Client Components, Server Components, Route Handlers, and Vitest.
import { csvCell } from "./csv";
import { isProPlanId, PRO_PLANS, type ProPlanId } from "./pricing";

export type DiscountType = "percent" | "fixed_inr" | "bonus_days";
export type CouponStatus =
  | "active"
  | "scheduled"
  | "paused"
  | "expired"
  | "exhausted";

export const RESERVATION_TTL_SEC = 1800; // 30 minutes
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface CouponRow {
  id: string;
  code: string;
  campaign_tag: string | null;
  note: string | null;
  discount_type: DiscountType;
  discount_value: number;
  max_discount_inr: number | null;
  applicable_plans: string | null;
  min_order_inr: number;
  first_time_only: number;
  allowed_email_domain: string | null;
  max_redemptions: number | null;
  current_redemptions: number;
  reserved_redemptions: number;
  max_per_user: number;
  starts_at: number | null;
  expires_at: number | null;
  active: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  total_discount_inr?: number;
  total_bonus_days?: number;
}

export interface CouponRedemptionRow {
  id: string;
  coupon_id: string;
  coupon_code: string;
  user_id: string;
  user_email?: string | null;
  user_slot: number;
  order_id: string;
  plan_id: string;
  base_amount_inr: number;
  discount_inr: number;
  final_amount_inr: number;
  bonus_days: number;
  status: "reserved" | "redeemed" | "late_redeemed" | "released";
  reserved_until: number | null;
  created_at: string;
  completed_at: string | null;
}

export interface ReferralSettings {
  enabled: boolean;
  friendDiscountPct: number;
  friendBonusDays: number;
  referrerBonusDays: number;
  minOrderInr: number;
  maxRewardsPerReferrer: number; // 0 = unlimited
}

export const DEFAULT_REFERRAL_SETTINGS: ReferralSettings = {
  enabled: true,
  friendDiscountPct: 15,
  friendBonusDays: 0,
  referrerBonusDays: 30,
  minOrderInr: 199,
  maxRewardsPerReferrer: 12,
};

export interface ReferralRow {
  id: string;
  referrer_user_id: string;
  referrer_email?: string | null;
  referred_user_id: string;
  referred_email?: string | null;
  referral_code: string;
  status: "pending" | "rewarded" | "rejected";
  qualifying_order_id: string | null;
  referred_discount_inr: number;
  friend_bonus_days: number;
  referrer_bonus_days: number;
  flagged: number;
  flag_reason: string | null;
  created_at: string;
  rewarded_at: string | null;
}

export interface TopReferrerRow {
  user_id: string;
  email: string;
  code: string;
  invited_count: number;
  rewarded_count: number;
  bonus_days_earned: number;
}

export interface UserReferralSummary {
  code: string;
  settings: ReferralSettings;
  pendingCount: number;
  rewardedCount: number;
  earnedBonusDays: number;
  pendingFriendReferralCode: string | null;
  friendQualification?: {
    hasLinkedKeys: boolean;
    hasQualifyingTrade: boolean;
    hasQualifyingOrder: boolean;
  } | null;
}

export interface CouponAdminDashboardData {
  kpis: {
    activeCoupons: number;
    totalCoupons: number;
    totalRedemptions: number;
    totalDiscountInr: number;
    pendingReferrals: number;
    rewardedReferrals: number;
    totalBonusDaysGranted: number;
  };
  coupons: CouponRow[];
  recentRedemptions: CouponRedemptionRow[];
  referralSettings: ReferralSettings;
  topReferrers: TopReferrerRow[];
  recentReferrals: ReferralRow[];
}

export type PromoPreviewResult =
  | {
      ok: true;
      kind: "coupon";
      code: string;
      couponId: string;
      planId: ProPlanId;
      discountType: DiscountType;
      benefitLabel: string;
      baseAmountInr: number;
      discountInr: number;
      finalAmountInr: number;
      bonusDays: number;
      isFreeComp: boolean;
    }
  | {
      ok: true;
      kind: "referral";
      code: string;
      referrerUserId: string;
      planId: ProPlanId;
      benefitLabel: string;
      baseAmountInr: number;
      discountInr: number;
      finalAmountInr: number;
      bonusDays: number;
      referrerBonusDays: number;
      isFreeComp: false;
    }
  | {
      ok: false;
      error: string;
    };

export function normalizePromoCode(raw: string): string {
  return raw.trim().replace(/\s+/g, "").toUpperCase();
}

export function isValidPromoCodeFormat(code: string): boolean {
  return /^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code);
}

/** Normalize an email address for anti-abuse matching (strips Gmail dots and +tags). */
export function canonicalizeEmail(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  if (at <= 0) return lower;
  let local = lower.slice(0, at);
  let domain = lower.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  const plus = local.indexOf("+");
  if (plus !== -1) local = local.slice(0, plus);
  if (domain === "gmail.com") {
    local = local.replace(/\./g, "");
  }
  return `${local}@${domain}`;
}

export function parseApplicablePlans(raw: string | null): ProPlanId[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (p): p is ProPlanId => typeof p === "string" && isProPlanId(p),
    );
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}

export function couponStatus(
  c: Pick<
    CouponRow,
    "active" | "starts_at" | "expires_at" | "max_redemptions" | "current_redemptions"
  >,
  nowSec = Math.floor(Date.now() / 1000),
): CouponStatus {
  if (!c.active) return "paused";
  if (c.expires_at != null && c.expires_at <= nowSec) return "expired";
  if (c.starts_at != null && c.starts_at > nowSec) return "scheduled";
  if (c.max_redemptions != null && c.current_redemptions >= c.max_redemptions) {
    return "exhausted";
  }
  return "active";
}

export function computeCouponDiscount(
  c: Pick<CouponRow, "discount_type" | "discount_value" | "max_discount_inr">,
  baseAmountInr: number,
): {
  baseAmountInr: number;
  discountInr: number;
  finalAmountInr: number;
  bonusDays: number;
  isFreeComp: boolean;
} {
  const base = Math.max(0, Math.trunc(baseAmountInr));
  let discountInr = 0;
  let bonusDays = 0;

  if (c.discount_type === "percent") {
    const pct = Math.max(0, Math.min(100, c.discount_value));
    let raw = Math.round((base * pct) / 100);
    if (c.max_discount_inr != null && c.max_discount_inr > 0) {
      raw = Math.min(raw, Math.trunc(c.max_discount_inr));
    }
    discountInr = Math.min(base, Math.max(0, raw));
  } else if (c.discount_type === "fixed_inr") {
    discountInr = Math.min(base, Math.max(0, Math.trunc(c.discount_value)));
  } else if (c.discount_type === "bonus_days") {
    bonusDays = Math.max(0, Math.trunc(c.discount_value));
  }

  const finalAmountInr = Math.max(0, base - discountInr);
  return {
    baseAmountInr: base,
    discountInr,
    finalAmountInr,
    bonusDays,
    isFreeComp: finalAmountInr === 0,
  };
}

export function computeReferralDiscount(
  settings: Pick<ReferralSettings, "friendDiscountPct" | "friendBonusDays">,
  baseAmountInr: number,
): {
  baseAmountInr: number;
  discountInr: number;
  finalAmountInr: number;
  bonusDays: number;
} {
  const base = Math.max(0, Math.trunc(baseAmountInr));
  const pct = Math.max(0, Math.min(50, Math.trunc(settings.friendDiscountPct)));
  const maxDiscount = base > 0 ? base - 1 : 0;
  const discountInr = Math.min(maxDiscount, Math.round((base * pct) / 100));
  return {
    baseAmountInr: base,
    discountInr,
    finalAmountInr: Math.max(0, base - discountInr),
    bonusDays: Math.max(0, Math.trunc(settings.friendBonusDays)),
  };
}

export function validateCouponEligibility(
  c: CouponRow,
  ctx: {
    planId: ProPlanId;
    baseAmountInr: number;
    userEmail: string;
    userUsedCount: number;
    isFirstTimeBuyer: boolean;
    nowSec?: number;
  },
): { ok: true } | { ok: false; error: string } {
  const nowSec = ctx.nowSec ?? Math.floor(Date.now() / 1000);

  if (!c.active) {
    return { ok: false, error: "This coupon is currently paused." };
  }
  if (c.expires_at != null && c.expires_at <= nowSec) {
    return { ok: false, error: "This coupon has expired." };
  }
  if (c.starts_at != null && c.starts_at > nowSec) {
    return { ok: false, error: "This coupon is not active yet." };
  }
  if (c.max_redemptions != null) {
    if (c.current_redemptions >= c.max_redemptions) {
      return {
        ok: false,
        error: "This coupon has reached its redemption limit.",
      };
    }
    if (c.current_redemptions + c.reserved_redemptions >= c.max_redemptions) {
      return {
        ok: false,
        error:
          "This coupon is temporarily reserved in another checkout. Try again shortly.",
      };
    }
  }
  if (ctx.userUsedCount >= Math.max(1, c.max_per_user)) {
    return {
      ok: false,
      error: "You have already used this coupon the maximum number of times.",
    };
  }
  const plans = parseApplicablePlans(c.applicable_plans);
  if (plans && !plans.includes(ctx.planId)) {
    const names = plans.map((p) => PRO_PLANS[p].label).join(", ");
    return {
      ok: false,
      error: `This coupon applies only to: ${names}.`,
    };
  }
  if (ctx.baseAmountInr < c.min_order_inr) {
    return {
      ok: false,
      error: `Minimum order of ₹${c.min_order_inr.toLocaleString("en-IN")} is required for this coupon.`,
    };
  }
  if (c.first_time_only && !ctx.isFirstTimeBuyer) {
    return {
      ok: false,
      error: "This coupon is valid only for first-time Pro upgrades.",
    };
  }
  if (c.allowed_email_domain && c.allowed_email_domain.trim()) {
    const rule = c.allowed_email_domain.trim().toLowerCase();
    const email = ctx.userEmail.trim().toLowerCase();
    const domain = email.split("@")[1] ?? "";
    const isExactEmail = !rule.startsWith("@") && rule.includes("@");
    const match = isExactEmail
      ? email === rule || canonicalizeEmail(email) === canonicalizeEmail(rule)
      : domain === rule.replace(/^@+/, "");
    if (!match) {
      return {
        ok: false,
        error: "This coupon is restricted to eligible email accounts.",
      };
    }
  }

  return { ok: true };
}

export function formatCouponBenefit(
  c: Pick<CouponRow, "discount_type" | "discount_value" | "max_discount_inr">,
): string {
  if (c.discount_type === "percent") {
    const base = `${c.discount_value}% off`;
    if (c.max_discount_inr != null && c.max_discount_inr > 0) {
      return `${base} (up to ₹${c.max_discount_inr.toLocaleString("en-IN")})`;
    }
    return base;
  }
  if (c.discount_type === "fixed_inr") {
    return `₹${c.discount_value.toLocaleString("en-IN")} off`;
  }
  return `+${c.discount_value} Pro ${c.discount_value === 1 ? "day" : "days"}`;
}

export function couponsToCsv(
  rows: {
    code: string;
    benefit: string;
    campaign_tag?: string | null;
    expires_at?: number | null;
  }[],
): string {
  const header = ["code", "benefit", "campaign_tag", "expires_utc"]
    .map(csvCell)
    .join(",");
  const lines = rows.map((r) =>
    [
      r.code,
      r.benefit,
      r.campaign_tag ?? "",
      r.expires_at ? new Date(r.expires_at * 1000).toISOString() : "",
    ]
      .map(csvCell)
      .join(","),
  );
  return [header, ...lines].join("\r\n");
}
