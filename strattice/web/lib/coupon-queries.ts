// Server-side D1 operations for coupons, redemption reservations, and referrals.
// Self-healing DDL guarantees tables and checkout columns exist on first use.
import "server-only";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { d1First, d1Query } from "./d1";
import {
  activatePrepaidPassFromWebhook,
  createPendingSubscription,
  extendProDays,
  getSubscription,
} from "./queries";
import {
  canonicalizeEmail,
  CODE_ALPHABET,
  computeCouponDiscount,
  computeReferralDiscount,
  couponStatus,
  DEFAULT_REFERRAL_SETTINGS,
  formatCouponBenefit,
  isValidPromoCodeFormat,
  normalizePromoCode,
  RESERVATION_TTL_SEC,
  validateCouponEligibility,
  type CouponAdminDashboardData,
  type CouponRedemptionRow,
  type CouponRow,
  type DiscountType,
  type PromoPreviewResult,
  type ReferralRow,
  type ReferralSettings,
  type TopReferrerRow,
  type UserReferralSummary,
} from "./coupons";
import { PRO_PLANS, type ProPlanId } from "./pricing";

const COUPON_DDL_STATEMENTS = [
  `create table if not exists coupons (
    id                   text primary key,
    code                 text unique not null,
    campaign_tag         text,
    note                 text,
    discount_type        text not null,
    discount_value       integer not null,
    max_discount_inr     integer,
    applicable_plans     text,
    min_order_inr        integer not null default 0,
    first_time_only      integer not null default 0,
    allowed_email_domain text,
    max_redemptions      integer,
    current_redemptions  integer not null default 0,
    reserved_redemptions integer not null default 0,
    max_per_user         integer not null default 1,
    starts_at            integer,
    expires_at           integer,
    active               integer not null default 1,
    created_by           text not null,
    created_at           text not null default (datetime('now')),
    updated_at           text not null default (datetime('now'))
  )`,
  `create index if not exists idx_coupons_active_expires on coupons(active, expires_at)`,
  `create index if not exists idx_coupons_campaign on coupons(campaign_tag)`,
  `create table if not exists coupon_redemptions (
    id               text primary key,
    coupon_id        text not null references coupons(id) on delete cascade,
    coupon_code      text not null,
    user_id          text not null references user(id) on delete cascade,
    user_slot        integer not null default 0,
    order_id         text unique not null,
    plan_id          text not null,
    base_amount_inr  integer not null,
    discount_inr     integer not null default 0,
    final_amount_inr integer not null,
    bonus_days       integer not null default 0,
    status           text not null default 'reserved',
    reserved_until   integer,
    created_at       text not null default (datetime('now')),
    completed_at     text
  )`,
  `create unique index if not exists idx_redemptions_user_slot
    on coupon_redemptions(coupon_id, user_id, user_slot)
    where status in ('reserved', 'redeemed')`,
  `create index if not exists idx_redemptions_coupon on coupon_redemptions(coupon_id, created_at desc)`,
  `create index if not exists idx_redemptions_user on coupon_redemptions(user_id, coupon_id)`,
  `create index if not exists idx_redemptions_reserved_ttl on coupon_redemptions(status, reserved_until)`,
  `create table if not exists referral_settings (
    id                       text primary key default 'singleton',
    enabled                  integer not null default 1,
    friend_discount_pct      integer not null default 15,
    friend_bonus_days        integer not null default 0,
    referrer_bonus_days      integer not null default 30,
    min_order_inr            integer not null default 199,
    max_rewards_per_referrer integer not null default 12,
    updated_at               text not null default (datetime('now')),
    updated_by               text
  )`,
  `create table if not exists referral_codes (
    user_id    text primary key references user(id) on delete cascade,
    code       text unique not null,
    active     integer not null default 1,
    created_at text not null default (datetime('now'))
  )`,
  `create table if not exists referrals (
    id                    text primary key,
    referrer_user_id      text not null references user(id) on delete cascade,
    referred_user_id      text unique not null references user(id) on delete cascade,
    referral_code         text not null,
    status                text not null default 'pending',
    qualifying_order_id   text unique,
    referred_discount_inr integer not null default 0,
    friend_bonus_days     integer not null default 0,
    referrer_bonus_days   integer not null default 0,
    signup_ip_hash        text,
    flagged               integer not null default 0,
    flag_reason           text,
    created_at            text not null default (datetime('now')),
    rewarded_at           text
  )`,
  `create index if not exists idx_referrals_referrer on referrals(referrer_user_id, status)`,
  `create index if not exists idx_referrals_created on referrals(created_at desc)`,
];

let schemaReadyPromise: Promise<void> | null = null;

export async function ensureCouponSchema(): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      try {
        await d1First("select 1 from referral_settings limit 1");
        return;
      } catch (e) {
        if (!String(e).includes("no such table")) throw e;
      }
      for (const sql of COUPON_DDL_STATEMENTS) {
        await d1Query(sql);
      }
    })().catch((e) => {
      schemaReadyPromise = null;
      throw e;
    });
  }
  await schemaReadyPromise;
}

export function generateRandomPromoCode(prefix = "", randomLen = 8): string {
  const bytes = randomBytes(Math.max(4, Math.min(24, randomLen)));
  let body = "";
  for (let i = 0; i < randomLen; i++) {
    body += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  const cleanPrefix = normalizePromoCode(prefix).replace(/[^A-Z0-9_-]/g, "");
  return cleanPrefix ? `${cleanPrefix}-${body}`.slice(0, 32) : body;
}

export function hashIpAddress(rawIp: string | null | undefined): string | null {
  if (!rawIp) return null;
  let clean = rawIp.trim();
  if (!clean || clean === "unknown") return null;
  if (clean.startsWith("::ffff:")) clean = clean.slice(7);
  const secret = process.env.BETTER_AUTH_SECRET || "strattice-ref-salt";
  return createHmac("sha256", secret).update(clean).digest("hex").slice(0, 32);
}

/** Release abandoned checkout reservations older than RESERVATION_TTL_SEC. */
export async function releaseExpiredReservations(
  nowSec = Math.floor(Date.now() / 1000),
): Promise<number> {
  await ensureCouponSchema();
  const expired = await d1Query<{ id: string }>(
    `select id from coupon_redemptions
     where status = 'reserved' and reserved_until is not null and reserved_until <= ?
     limit 50`,
    [nowSec],
  );
  let released = 0;
  for (const row of expired) {
    const res = await d1Query<{ coupon_id: string }>(
      `update coupon_redemptions
       set status = 'released', completed_at = datetime('now')
       where id = ? and status = 'reserved'
       returning coupon_id`,
      [row.id],
    );
    if (res[0]?.coupon_id) {
      await d1Query(
        `update coupons
         set reserved_redemptions = max(0, reserved_redemptions - 1),
             updated_at = datetime('now')
         where id = ?`,
        [res[0].coupon_id],
      );
      released++;
    }
  }
  return released;
}

export async function isFirstTimeProBuyer(userId: string): Promise<boolean> {
  const [subRow, redemptionRow] = await Promise.all([
    d1First<{ x: number }>(
      "select 1 as x from subscriptions where user_id = ? and cashfree_sub_id is not null limit 1",
      [userId],
    ),
    d1First<{ x: number }>(
      "select 1 as x from coupon_redemptions where user_id = ? and status = 'redeemed' limit 1",
      [userId],
    ),
  ]);
  if (subRow || redemptionRow) return false;
  try {
    const checkoutRow = await d1First<{ x: number }>(
      "select 1 as x from subscription_checkouts where user_id = ? and status = 'active' limit 1",
      [userId],
    );
    if (checkoutRow) return false;
  } catch (e) {
    if (!String(e).includes("no such table: subscription_checkouts")) throw e;
  }
  return true;
}

// ---------- referral settings & user codes ----------

interface RawReferralSettings {
  enabled: number;
  friend_discount_pct: number;
  friend_bonus_days: number;
  referrer_bonus_days: number;
  min_order_inr: number;
  max_rewards_per_referrer: number;
}

export async function getReferralSettings(): Promise<ReferralSettings> {
  await ensureCouponSchema();
  const row = await d1First<RawReferralSettings>(
    `select enabled, friend_discount_pct, friend_bonus_days,
            referrer_bonus_days, min_order_inr, max_rewards_per_referrer
     from referral_settings where id = 'singleton'`,
  );
  if (!row) return { ...DEFAULT_REFERRAL_SETTINGS };
  return {
    enabled: !!row.enabled,
    friendDiscountPct: Number(row.friend_discount_pct),
    friendBonusDays: Number(row.friend_bonus_days),
    referrerBonusDays: Number(row.referrer_bonus_days),
    minOrderInr: Number(row.min_order_inr),
    maxRewardsPerReferrer: Number(row.max_rewards_per_referrer),
  };
}

export async function updateReferralSettingsAdmin(
  adminEmail: string,
  next: ReferralSettings,
): Promise<ReferralSettings> {
  await ensureCouponSchema();
  const clean: ReferralSettings = {
    enabled: !!next.enabled,
    friendDiscountPct: Math.max(0, Math.min(50, Math.trunc(next.friendDiscountPct))),
    friendBonusDays: Math.max(0, Math.min(365, Math.trunc(next.friendBonusDays))),
    referrerBonusDays: Math.max(0, Math.min(365, Math.trunc(next.referrerBonusDays))),
    minOrderInr: Math.max(0, Math.min(50_000, Math.trunc(next.minOrderInr))),
    maxRewardsPerReferrer: Math.max(
      0,
      Math.min(1000, Math.trunc(next.maxRewardsPerReferrer)),
    ),
  };
  await d1Query(
    `insert into referral_settings(
       id, enabled, friend_discount_pct, friend_bonus_days,
       referrer_bonus_days, min_order_inr, max_rewards_per_referrer,
       updated_at, updated_by
     ) values ('singleton', ?, ?, ?, ?, ?, ?, datetime('now'), ?)
     on conflict(id) do update set
       enabled=excluded.enabled,
       friend_discount_pct=excluded.friend_discount_pct,
       friend_bonus_days=excluded.friend_bonus_days,
       referrer_bonus_days=excluded.referrer_bonus_days,
       min_order_inr=excluded.min_order_inr,
       max_rewards_per_referrer=excluded.max_rewards_per_referrer,
       updated_at=datetime('now'),
       updated_by=excluded.updated_by`,
    [
      clean.enabled ? 1 : 0,
      clean.friendDiscountPct,
      clean.friendBonusDays,
      clean.referrerBonusDays,
      clean.minOrderInr,
      clean.maxRewardsPerReferrer,
      adminEmail,
    ],
  );
  return clean;
}

export async function getOrCreateReferralCode(userId: string): Promise<string> {
  await ensureCouponSchema();
  const existing = await d1First<{ code: string }>(
    "select code from referral_codes where user_id = ?",
    [userId],
  );
  if (existing?.code) return existing.code;

  for (let i = 0; i < 6; i++) {
    const candidate = generateRandomPromoCode("STR", 6);
    const couponCollision = await d1First<{ id: string }>(
      "select id from coupons where code = ? limit 1",
      [candidate],
    );
    if (couponCollision) continue;
    try {
      await d1Query(
        `insert into referral_codes(user_id, code, active) values (?, ?, 1)`,
        [userId, candidate],
      );
      return candidate;
    } catch (e) {
      const msg = String(e);
      if (!msg.includes("UNIQUE")) throw e;
      const race = await d1First<{ code: string }>(
        "select code from referral_codes where user_id = ?",
        [userId],
      );
      if (race?.code) return race.code;
    }
  }
  throw new Error("Could not allocate a unique referral code.");
}

async function detectReferralAbuse(args: {
  referrerUserId: string;
  referredUserId: string;
  referredEmail: string;
  referrerEmail: string;
  rawIp: string | null;
  ipHash: string | null;
}): Promise<{ blockError?: string; flagged: number; flagReason: string | null }> {
  if (args.referrerUserId === args.referredUserId) {
    return {
      blockError: "You cannot apply your own referral code.",
      flagged: 1,
      flagReason: "self_user",
    };
  }
  if (
    canonicalizeEmail(args.referrerEmail) ===
    canonicalizeEmail(args.referredEmail)
  ) {
    return {
      blockError: "You cannot use a referral code from your own email alias.",
      flagged: 1,
      flagReason: "canonical_email",
    };
  }

  let flagged = 0;
  let flagReason: string | null = null;

  if (args.rawIp) {
    const sameIpSession = await d1First<{ x: number }>(
      "select 1 as x from session where userId = ? and ipAddress = ? limit 1",
      [args.referrerUserId, args.rawIp],
    );
    if (sameIpSession) {
      flagged = 1;
      flagReason = "same_ip_as_referrer";
    }
  }

  if (!flagged && args.ipHash) {
    const recentSameIp = await d1First<{ x: number }>(
      `select 1 as x from referrals
       where referrer_user_id = ? and signup_ip_hash = ?
         and created_at >= datetime('now', '-1 day')
       limit 1`,
      [args.referrerUserId, args.ipHash],
    );
    if (recentSameIp) {
      flagged = 1;
      flagReason = "repeat_ip_24h";
    }
  }

  return { flagged, flagReason };
}

export async function bindReferralFromCookie(args: {
  userId: string;
  userEmail: string;
  rawCode: string;
  rawIp?: string | null;
}): Promise<boolean> {
  await ensureCouponSchema();
  const code = normalizePromoCode(args.rawCode);
  if (!isValidPromoCodeFormat(code)) return false;

  const settings = await getReferralSettings();
  if (!settings.enabled) return false;

  const [existingRef, firstTime, refOwner] = await Promise.all([
    d1First<{ id: string }>(
      "select id from referrals where referred_user_id = ?",
      [args.userId],
    ),
    isFirstTimeProBuyer(args.userId),
    d1First<{ user_id: string; email: string }>(
      `select rc.user_id, u.email
       from referral_codes rc
       join user u on u.id = rc.user_id
       where rc.code = ? and rc.active = 1`,
      [code],
    ),
  ]);
  if (existingRef || !firstTime || !refOwner) return false;

  const ipHash = hashIpAddress(args.rawIp);
  const abuse = await detectReferralAbuse({
    referrerUserId: refOwner.user_id,
    referredUserId: args.userId,
    referredEmail: args.userEmail,
    referrerEmail: refOwner.email,
    rawIp: args.rawIp ?? null,
    ipHash,
  });
  if (abuse.blockError) return false;

  await d1Query(
    `insert into referrals(
       id, referrer_user_id, referred_user_id, referral_code, status,
       referrer_bonus_days, friend_bonus_days, signup_ip_hash, flagged, flag_reason
     ) values (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
     on conflict(referred_user_id) do nothing`,
    [
      randomUUID(),
      refOwner.user_id,
      args.userId,
      code,
      settings.referrerBonusDays,
      settings.friendBonusDays,
      ipHash,
      abuse.flagged,
      abuse.flagReason,
    ],
  );
  return true;
}

export async function hasQualifyingTradeAfterKeyLink(
  userId: string,
): Promise<boolean> {
  try {
    const row = await d1First<{ ok: number }>(
      `select 1 as ok
       from trades t
       join exchange_credentials ec on ec.user_id = t.user_id
       where t.user_id = ?
         and t.status in ('placed', 'dry_run')
         and datetime(t.ts) >= datetime(ec.created_at)
       limit 1`,
      [userId],
    );
    return !!row?.ok;
  } catch {
    return false;
  }
}

export async function trySettleReferralAfterTrade(userId: string): Promise<{
  referralRewarded: {
    referrerUserId: string;
    referrerEmail: string;
    bonusDays: number;
  } | null;
}> {
  await ensureCouponSchema();
  const settings = await getReferralSettings();
  if (!settings.enabled) {
    return { referralRewarded: null };
  }

  const pendingRef = await d1First<{
    id: string;
    referrer_user_id: string;
    referrer_bonus_days: number;
    flagged: number;
    qualifying_order_id: string | null;
  }>(
    `select id, referrer_user_id, referrer_bonus_days, flagged, qualifying_order_id
     from referrals
     where referred_user_id = ? and status = 'pending'`,
    [userId],
  );
  if (!pendingRef || pendingRef.flagged) {
    return { referralRewarded: null };
  }

  if (settings.minOrderInr > 0 && !pendingRef.qualifying_order_id) {
    return { referralRewarded: null };
  }

  const tradedAfterKeys = await hasQualifyingTradeAfterKeyLink(userId);
  if (!tradedAfterKeys) {
    return { referralRewarded: null };
  }

  if (settings.maxRewardsPerReferrer > 0) {
    const cnt = await d1First<{ n: number }>(
      "select count(*) as n from referrals where referrer_user_id = ? and status = 'rewarded'",
      [pendingRef.referrer_user_id],
    );
    if (Number(cnt?.n ?? 0) >= settings.maxRewardsPerReferrer) {
      return { referralRewarded: null };
    }
  }

  const payoutDays = Math.max(
    0,
    pendingRef.referrer_bonus_days || settings.referrerBonusDays,
  );
  const claimed = await d1Query<{
    referrer_user_id: string;
    referrer_bonus_days: number;
  }>(
    `update referrals
     set status = 'rewarded',
         referrer_bonus_days = ?,
         rewarded_at = datetime('now')
     where id = ? and status = 'pending'
     returning referrer_user_id, referrer_bonus_days`,
    [payoutDays, pendingRef.id],
  );
  if (!claimed[0]) {
    return { referralRewarded: null };
  }

  if (payoutDays > 0) {
    await extendProDays(claimed[0].referrer_user_id, payoutDays);
  }
  const refUser = await d1First<{ email: string }>(
    "select email from user where id = ?",
    [claimed[0].referrer_user_id],
  );
  return {
    referralRewarded: {
      referrerUserId: claimed[0].referrer_user_id,
      referrerEmail: refUser?.email ?? "",
      bonusDays: payoutDays,
    },
  };
}

export async function getUserReferralSummary(
  userId: string,
): Promise<UserReferralSummary> {
  await ensureCouponSchema();

  // Catch-up: settle if the user (or any of the user's pending invitees) already met
  // both the paid-upgrade (when required) and trade-after-key-link gates.
  await trySettleReferralAfterTrade(userId).catch(() => null);
  const pendingInvitees = await d1Query<{ referred_user_id: string }>(
    "select referred_user_id from referrals where referrer_user_id = ? and status = 'pending' and flagged = 0 limit 25",
    [userId],
  ).catch(() => []);
  for (const inv of pendingInvitees) {
    await trySettleReferralAfterTrade(inv.referred_user_id).catch(() => null);
  }

  const [code, settings, statsRow, friendRef, hasKeysRow, hasQualTrade] =
    await Promise.all([
      getOrCreateReferralCode(userId),
      getReferralSettings(),
      d1First<{ pending: number; rewarded: number; days: number }>(
        `select
           coalesce(sum(case when status = 'pending' then 1 else 0 end), 0) as pending,
           coalesce(sum(case when status = 'rewarded' then 1 else 0 end), 0) as rewarded,
           coalesce(sum(case when status = 'rewarded' then referrer_bonus_days else 0 end), 0) as days
         from referrals where referrer_user_id = ?`,
        [userId],
      ),
      d1First<{ referral_code: string; qualifying_order_id: string | null }>(
        "select referral_code, qualifying_order_id from referrals where referred_user_id = ? and status = 'pending'",
        [userId],
      ),
      d1First<{ ok: number }>(
        "select 1 as ok from exchange_credentials where user_id = ?",
        [userId],
      ).catch(() => null),
      hasQualifyingTradeAfterKeyLink(userId),
    ]);

  let pendingFriendReferralCode: string | null = null;
  if (settings.enabled && friendRef?.referral_code) {
    if (await isFirstTimeProBuyer(userId)) {
      pendingFriendReferralCode = friendRef.referral_code;
    }
  }

  return {
    code,
    settings,
    pendingCount: Number(statsRow?.pending ?? 0),
    rewardedCount: Number(statsRow?.rewarded ?? 0),
    earnedBonusDays: Number(statsRow?.days ?? 0),
    pendingFriendReferralCode,
    friendQualification: friendRef
      ? {
          hasLinkedKeys: !!hasKeysRow?.ok,
          hasQualifyingTrade: hasQualTrade,
          hasQualifyingOrder: !!friendRef.qualifying_order_id,
        }
      : null,
  };
}

// ---------- promo evaluation, atomic reservation & settlement ----------

export async function evaluatePromoForUser(args: {
  userId: string;
  userEmail: string;
  planId: ProPlanId;
  rawCode: string;
  nowSec?: number;
}): Promise<PromoPreviewResult> {
  await ensureCouponSchema();
  const nowSec = args.nowSec ?? Math.floor(Date.now() / 1000);
  await releaseExpiredReservations(nowSec);

  const code = normalizePromoCode(args.rawCode);
  if (!isValidPromoCodeFormat(code)) {
    return { ok: false, error: "Enter a valid coupon or referral code." };
  }

  const baseAmountInr = PRO_PLANS[args.planId].priceInr;
  const coupon = await d1First<CouponRow>(
    "select * from coupons where code = ?",
    [code],
  );

  if (coupon) {
    const [usedRow, firstTime] = await Promise.all([
      d1First<{ n: number }>(
        `select count(*) as n from coupon_redemptions
         where coupon_id = ? and user_id = ? and status in ('reserved', 'redeemed')`,
        [coupon.id, args.userId],
      ),
      isFirstTimeProBuyer(args.userId),
    ]);
    const check = validateCouponEligibility(coupon, {
      planId: args.planId,
      baseAmountInr,
      userEmail: args.userEmail,
      userUsedCount: Number(usedRow?.n ?? 0),
      isFirstTimeBuyer: firstTime,
      nowSec,
    });
    if (!check.ok) return check;

    const calc = computeCouponDiscount(coupon, baseAmountInr);
    return {
      ok: true,
      kind: "coupon",
      code: coupon.code,
      couponId: coupon.id,
      planId: args.planId,
      discountType: coupon.discount_type,
      benefitLabel: formatCouponBenefit(coupon),
      ...calc,
    };
  }

  const refOwner = await d1First<{ user_id: string; email: string; code: string }>(
    `select rc.user_id, u.email, rc.code
     from referral_codes rc
     join user u on u.id = rc.user_id
     where rc.code = ? and rc.active = 1`,
    [code],
  );
  if (!refOwner) {
    return { ok: false, error: "Code not found or no longer active." };
  }

  const settings = await getReferralSettings();
  if (!settings.enabled) {
    return { ok: false, error: "Referral codes are currently paused." };
  }
  if (
    refOwner.user_id === args.userId ||
    canonicalizeEmail(refOwner.email) === canonicalizeEmail(args.userEmail)
  ) {
    return { ok: false, error: "You cannot apply your own referral code." };
  }

  const [existingRef, firstTime] = await Promise.all([
    d1First<{ referrer_user_id: string; status: string }>(
      "select referrer_user_id, status from referrals where referred_user_id = ?",
      [args.userId],
    ),
    isFirstTimeProBuyer(args.userId),
  ]);
  if (existingRef?.status === "rewarded") {
    return {
      ok: false,
      error: "A referral reward has already been used on this account.",
    };
  }
  if (existingRef?.status === "rejected") {
    return { ok: false, error: "This account is not eligible for referral discounts." };
  }
  if (existingRef && existingRef.referrer_user_id !== refOwner.user_id) {
    return {
      ok: false,
      error: "Another referral code is already linked to your account.",
    };
  }
  if (!firstTime) {
    return {
      ok: false,
      error: "Referral discounts apply only on first-time Pro upgrades.",
    };
  }
  if (baseAmountInr < settings.minOrderInr) {
    return {
      ok: false,
      error: `Referral codes apply on orders of ₹${settings.minOrderInr.toLocaleString("en-IN")} or more.`,
    };
  }

  const calc = computeReferralDiscount(settings, baseAmountInr);
  if (calc.discountInr <= 0 && calc.bonusDays <= 0) {
    return { ok: false, error: "Referral reward is currently not configured." };
  }

  const benefitParts: string[] = [];
  if (settings.friendDiscountPct > 0) benefitParts.push(`${settings.friendDiscountPct}% off`);
  if (settings.friendBonusDays > 0) {
    benefitParts.push(`+${settings.friendBonusDays} bonus days`);
  }

  return {
    ok: true,
    kind: "referral",
    code: refOwner.code,
    referrerUserId: refOwner.user_id,
    planId: args.planId,
    benefitLabel: benefitParts.join(" + ") || "Referral discount",
    ...calc,
    referrerBonusDays: settings.referrerBonusDays,
    isFreeComp: false,
  };
}

async function allocateCouponUserSlot(
  couponId: string,
  userId: string,
  maxPerUser: number,
): Promise<number> {
  const usedRows = await d1Query<{ user_slot: number }>(
    `select user_slot from coupon_redemptions
     where coupon_id = ? and user_id = ? and status in ('reserved', 'redeemed')`,
    [couponId, userId],
  );
  const used = new Set(usedRows.map((r) => Number(r.user_slot)));
  const cap = Math.max(1, maxPerUser);
  for (let slot = 0; slot < cap; slot++) {
    if (!used.has(slot)) return slot;
  }
  throw new Error("You have already used this coupon the maximum number of times.");
}

export async function reservePromoForOrder(args: {
  orderId: string;
  userId: string;
  userEmail: string;
  planId: ProPlanId;
  rawCode: string;
  rawIp?: string | null;
  nowSec?: number;
}): Promise<PromoPreviewResult & { ok: true }> {
  const nowSec = args.nowSec ?? Math.floor(Date.now() / 1000);
  const preview = await evaluatePromoForUser({
    userId: args.userId,
    userEmail: args.userEmail,
    planId: args.planId,
    rawCode: args.rawCode,
    nowSec,
  });
  if (!preview.ok) {
    throw new Error(preview.error);
  }

  if (preview.kind === "coupon") {
    if (preview.isFreeComp) {
      throw new Error("100% off coupons activate directly without payment.");
    }
    const coupon = await d1First<CouponRow>("select * from coupons where id = ?", [
      preview.couponId,
    ]);
    if (!coupon) throw new Error("Coupon not found.");

    const slot = await allocateCouponUserSlot(
      coupon.id,
      args.userId,
      coupon.max_per_user,
    );
    const redemptionId = randomUUID();
    const reservedUntil = nowSec + RESERVATION_TTL_SEC;

    try {
      await d1Query(
        `insert into coupon_redemptions(
           id, coupon_id, coupon_code, user_id, user_slot, order_id, plan_id,
           base_amount_inr, discount_inr, final_amount_inr, bonus_days, status, reserved_until
         ) values (?,?,?,?,?,?,?,?,?,?,?,'reserved',?)`,
        [
          redemptionId,
          coupon.id,
          coupon.code,
          args.userId,
          slot,
          args.orderId,
          args.planId,
          preview.baseAmountInr,
          preview.discountInr,
          preview.finalAmountInr,
          preview.bonusDays,
          reservedUntil,
        ],
      );
    } catch (e) {
      if (String(e).includes("UNIQUE")) {
        throw new Error(
          "You already have an active checkout or redemption for this coupon.",
        );
      }
      throw e;
    }

    const claimed = await d1Query<{ id: string }>(
      `update coupons
       set reserved_redemptions = reserved_redemptions + 1,
           updated_at = datetime('now')
       where id = ?
         and active = 1
         and (starts_at is null or starts_at <= ?)
         and (expires_at is null or expires_at > ?)
         and (max_redemptions is null or (current_redemptions + reserved_redemptions) < max_redemptions)
       returning id`,
      [coupon.id, nowSec, nowSec],
    );
    if (!claimed[0]?.id) {
      await d1Query(
        `update coupon_redemptions
         set status = 'released', completed_at = datetime('now')
         where id = ?`,
        [redemptionId],
      );
      throw new Error("This coupon has reached its redemption limit.");
    }

    await createPendingSubscription(args.userId, args.orderId, args.planId, {
      baseAmountInr: preview.baseAmountInr,
      discountInr: preview.discountInr,
      expectedAmountInr: preview.finalAmountInr,
      bonusDays: preview.bonusDays,
      couponId: coupon.id,
      couponCode: coupon.code,
    });
    return preview;
  }

  // Referral reservation: bind pending referral row + store discounted checkout.
  const refOwner = await d1First<{ email: string }>(
    "select email from user where id = ?",
    [preview.referrerUserId],
  );
  const ipHash = hashIpAddress(args.rawIp);
  const abuse = await detectReferralAbuse({
    referrerUserId: preview.referrerUserId,
    referredUserId: args.userId,
    referredEmail: args.userEmail,
    referrerEmail: refOwner?.email ?? "",
    rawIp: args.rawIp ?? null,
    ipHash,
  });
  if (abuse.blockError) {
    throw new Error(abuse.blockError);
  }

  // Prevent a first-time user from minting multiple concurrent discounted referral orders.
  try {
    const activeRefCheckout = await d1First<{ cashfree_sub_id: string }>(
      `select cashfree_sub_id from subscription_checkouts
       where user_id = ? and referral_id is not null and status = 'pending'
         and created_at >= datetime('now', '-25 minutes')
       limit 1`,
      [args.userId],
    );
    if (activeRefCheckout) {
      throw new Error(
        "You already have an active referral checkout. Complete it or try again in 25 minutes.",
      );
    }
  } catch (e) {
    const msg = String(e);
    if (
      !msg.includes("no such table: subscription_checkouts") &&
      !msg.includes("no such column:")
    ) {
      throw e;
    }
  }

  let refRow = await d1First<{ id: string }>(
    "select id from referrals where referred_user_id = ?",
    [args.userId],
  );
  if (!refRow) {
    const newId = randomUUID();
    await d1Query(
      `insert into referrals(
         id, referrer_user_id, referred_user_id, referral_code, status,
         referred_discount_inr, friend_bonus_days, referrer_bonus_days,
         signup_ip_hash, flagged, flag_reason
       ) values (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)
       on conflict(referred_user_id) do nothing`,
      [
        newId,
        preview.referrerUserId,
        args.userId,
        preview.code,
        preview.discountInr,
        preview.bonusDays,
        preview.referrerBonusDays,
        ipHash,
        abuse.flagged,
        abuse.flagReason,
      ],
    );
    refRow = await d1First<{ id: string }>(
      "select id from referrals where referred_user_id = ?",
      [args.userId],
    );
  } else {
    await d1Query(
      `update referrals
       set referred_discount_inr = ?, friend_bonus_days = ?, referrer_bonus_days = ?
       where id = ? and status = 'pending'`,
      [
        preview.discountInr,
        preview.bonusDays,
        preview.referrerBonusDays,
        refRow.id,
      ],
    );
  }

  await createPendingSubscription(args.userId, args.orderId, args.planId, {
    baseAmountInr: preview.baseAmountInr,
    discountInr: preview.discountInr,
    expectedAmountInr: preview.finalAmountInr,
    bonusDays: preview.bonusDays,
    referralId: refRow?.id ?? null,
    referralCode: preview.code,
  });
  return preview;
}

/** Atomically redeem a 100%-off comped coupon without Cashfree. */
export async function redeemCompedCouponOrder(args: {
  userId: string;
  userEmail: string;
  planId: ProPlanId;
  rawCode: string;
  nowSec?: number;
}): Promise<{
  orderId: string;
  validUntilUnix: number;
  totalDays: number;
  code: string;
  planLabel: string;
}> {
  const nowSec = args.nowSec ?? Math.floor(Date.now() / 1000);
  const preview = await evaluatePromoForUser({
    userId: args.userId,
    userEmail: args.userEmail,
    planId: args.planId,
    rawCode: args.rawCode,
    nowSec,
  });
  if (!preview.ok) throw new Error(preview.error);
  if (preview.kind !== "coupon" || !preview.isFreeComp) {
    throw new Error("This code still requires checkout payment.");
  }

  const coupon = await d1First<CouponRow>("select * from coupons where id = ?", [
    preview.couponId,
  ]);
  if (!coupon) throw new Error("Coupon not found.");

  const orderId = `comp_${nowSec}_${randomUUID().slice(0, 8)}`;
  const slot = await allocateCouponUserSlot(
    coupon.id,
    args.userId,
    coupon.max_per_user,
  );
  const redemptionId = randomUUID();

  try {
    await d1Query(
      `insert into coupon_redemptions(
         id, coupon_id, coupon_code, user_id, user_slot, order_id, plan_id,
         base_amount_inr, discount_inr, final_amount_inr, bonus_days,
         status, reserved_until, completed_at
       ) values (?,?,?,?,?,?,?,?,?,?,?,'redeemed', null, datetime('now'))`,
      [
        redemptionId,
        coupon.id,
        coupon.code,
        args.userId,
        slot,
        orderId,
        args.planId,
        preview.baseAmountInr,
        preview.discountInr,
        0,
        preview.bonusDays,
      ],
    );
  } catch (e) {
    if (String(e).includes("UNIQUE")) {
      throw new Error("You have already used this coupon.");
    }
    throw e;
  }

  const claimed = await d1Query<{ id: string }>(
    `update coupons
     set current_redemptions = current_redemptions + 1,
         updated_at = datetime('now')
     where id = ?
       and active = 1
       and (starts_at is null or starts_at <= ?)
       and (expires_at is null or expires_at > ?)
       and (max_redemptions is null or (current_redemptions + reserved_redemptions) < max_redemptions)
     returning id`,
    [coupon.id, nowSec, nowSec],
  );
  if (!claimed[0]?.id) {
    await d1Query(
      `update coupon_redemptions
       set status = 'released', completed_at = datetime('now')
       where id = ?`,
      [redemptionId],
    );
    throw new Error("This coupon has reached its redemption limit.");
  }

  const plan = PRO_PLANS[args.planId];
  const totalDays = plan.durationDays + preview.bonusDays;
  await createPendingSubscription(args.userId, orderId, args.planId, {
    status: "active",
    baseAmountInr: preview.baseAmountInr,
    discountInr: preview.discountInr,
    expectedAmountInr: 0,
    bonusDays: preview.bonusDays,
    couponId: coupon.id,
    couponCode: coupon.code,
  });

  // Preserve active recurring Cashfree mandate if present; otherwise activate Pro pass.
  const curSub = await getSubscription(args.userId);
  const validUntilUnix = curSub?.cashfree_sub_id
    ? await extendProDays(args.userId, totalDays)
    : await activatePrepaidPassFromWebhook({
        userId: args.userId,
        orderId,
        durationDays: totalDays,
        eventTs: nowSec,
      });

  return {
    orderId,
    validUntilUnix,
    totalDays,
    code: coupon.code,
    planLabel: plan.label,
  };
}

export async function settlePromoOnWebhookPayment(args: {
  orderId: string;
  userId: string;
  paidAmountInr: number;
  baseAmountInr?: number;
  eventTs: number;
}): Promise<{
  referralRewarded: {
    referrerUserId: string;
    referrerEmail: string;
    bonusDays: number;
  } | null;
}> {
  await ensureCouponSchema();

  // 1. Settle coupon redemption reservation (if any).
  const transitioned = await d1Query<{ coupon_id: string }>(
    `update coupon_redemptions
     set status = 'redeemed', completed_at = datetime('now')
     where order_id = ? and status = 'reserved'
     returning coupon_id`,
    [args.orderId],
  );
  if (transitioned[0]?.coupon_id) {
    await d1Query(
      `update coupons
       set current_redemptions = current_redemptions + 1,
           reserved_redemptions = max(0, reserved_redemptions - 1),
           updated_at = datetime('now')
       where id = ?`,
      [transitioned[0].coupon_id],
    );
  } else {
    // Late payment after reservation expiry: honor payment safely without violating user_slot index.
    const lateRow = await d1First<{ id: string; coupon_id: string }>(
      "select id, coupon_id from coupon_redemptions where order_id = ? and status = 'released'",
      [args.orderId],
    );
    if (lateRow?.coupon_id) {
      let claimedLate: { coupon_id: string }[] = [];
      try {
        claimedLate = await d1Query<{ coupon_id: string }>(
          `update coupon_redemptions
           set status = 'redeemed', completed_at = datetime('now')
           where id = ? and status = 'released'
           returning coupon_id`,
          [lateRow.id],
        );
      } catch (e) {
        if (!String(e).includes("UNIQUE")) throw e;
        claimedLate = await d1Query<{ coupon_id: string }>(
          `update coupon_redemptions
           set status = 'late_redeemed', completed_at = datetime('now')
           where id = ? and status = 'released'
           returning coupon_id`,
          [lateRow.id],
        );
      }
      if (claimedLate[0]?.coupon_id) {
        await d1Query(
          `update coupons
           set current_redemptions = current_redemptions + 1,
               updated_at = datetime('now')
           where id = ?`,
          [claimedLate[0].coupon_id],
        );
      }
    }
  }

  // 2. Settle pending referral reward ONLY on actual paid orders (> 0 INR).
  if (args.paidAmountInr <= 0) {
    return { referralRewarded: null };
  }

  const settings = await getReferralSettings();
  const qualifyingBase = Math.max(args.paidAmountInr, args.baseAmountInr ?? 0);
  if (!settings.enabled || qualifyingBase < settings.minOrderInr) {
    return { referralRewarded: null };
  }

  const pendingRef = await d1First<{
    id: string;
    referrer_user_id: string;
    referrer_bonus_days: number;
    flagged: number;
  }>(
    `select id, referrer_user_id, referrer_bonus_days, flagged
     from referrals
     where referred_user_id = ? and status = 'pending'`,
    [args.userId],
  );
  if (!pendingRef) {
    return { referralRewarded: null };
  }
  if (pendingRef.flagged) {
    await d1Query(
      `update referrals
       set qualifying_order_id = coalesce(qualifying_order_id, ?)
       where id = ? and status = 'pending'`,
      [args.orderId, pendingRef.id],
    );
    return { referralRewarded: null };
  }

  // Record qualifying order immediately, then enforce trade-after-key-link gate.
  await d1Query(
    `update referrals
     set qualifying_order_id = coalesce(qualifying_order_id, ?)
     where id = ? and status = 'pending'`,
    [args.orderId, pendingRef.id],
  );

  const tradedAfterKeys = await hasQualifyingTradeAfterKeyLink(args.userId);
  if (!tradedAfterKeys) {
    return { referralRewarded: null };
  }

  if (settings.maxRewardsPerReferrer > 0) {
    const cnt = await d1First<{ n: number }>(
      "select count(*) as n from referrals where referrer_user_id = ? and status = 'rewarded'",
      [pendingRef.referrer_user_id],
    );
    if (Number(cnt?.n ?? 0) >= settings.maxRewardsPerReferrer) {
      return { referralRewarded: null };
    }
  }

  const payoutDays = Math.max(
    0,
    pendingRef.referrer_bonus_days || settings.referrerBonusDays,
  );
  const claimed = await d1Query<{
    referrer_user_id: string;
    referrer_bonus_days: number;
  }>(
    `update referrals
     set status = 'rewarded',
         qualifying_order_id = ?,
         referrer_bonus_days = ?,
         rewarded_at = datetime('now')
     where id = ? and status = 'pending'
     returning referrer_user_id, referrer_bonus_days`,
    [args.orderId, payoutDays, pendingRef.id],
  );
  if (!claimed[0]) {
    return { referralRewarded: null };
  }

  if (payoutDays > 0) {
    await extendProDays(claimed[0].referrer_user_id, payoutDays);
  }
  const refUser = await d1First<{ email: string }>(
    "select email from user where id = ?",
    [claimed[0].referrer_user_id],
  );
  return {
    referralRewarded: {
      referrerUserId: claimed[0].referrer_user_id,
      referrerEmail: refUser?.email ?? "",
      bonusDays: payoutDays,
    },
  };
}

export async function releasePromoOnWebhookFailure(
  orderId: string,
): Promise<void> {
  await ensureCouponSchema();
  const res = await d1Query<{ coupon_id: string }>(
    `update coupon_redemptions
     set status = 'released', completed_at = datetime('now')
     where order_id = ? and status = 'reserved'
     returning coupon_id`,
    [orderId],
  );
  if (res[0]?.coupon_id) {
    await d1Query(
      `update coupons
       set reserved_redemptions = max(0, reserved_redemptions - 1),
           updated_at = datetime('now')
       where id = ?`,
      [res[0].coupon_id],
    );
  }
}

/** Release all active coupon reservations owned by `userId` before account deletion. */
export async function releaseUserReservationsBeforeDelete(
  userId: string,
): Promise<void> {
  await ensureCouponSchema();
  const rows = await d1Query<{ coupon_id: string }>(
    `update coupon_redemptions
     set status = 'released', completed_at = datetime('now')
     where user_id = ? and status = 'reserved'
     returning coupon_id`,
    [userId],
  );
  for (const r of rows) {
    await d1Query(
      `update coupons
       set reserved_redemptions = max(0, reserved_redemptions - 1),
           updated_at = datetime('now')
       where id = ?`,
      [r.coupon_id],
    );
  }
}

// ---------- admin CRUD & analytics ----------

export interface CreateCouponInput {
  code: string;
  campaignTag?: string | null;
  note?: string | null;
  discountType: DiscountType;
  discountValue: number;
  maxDiscountInr?: number | null;
  applicablePlans?: ProPlanId[] | null;
  minOrderInr?: number;
  firstTimeOnly?: boolean;
  allowedEmailDomain?: string | null;
  maxRedemptions?: number | null;
  maxPerUser?: number;
  startsAt?: number | null;
  expiresAt?: number | null;
  active?: boolean;
  createdBy: string;
}

function validateCreateCouponFields(input: CreateCouponInput) {
  const code = normalizePromoCode(input.code);
  if (!isValidPromoCodeFormat(code)) {
    throw new Error(
      "Code must be 3-32 characters using A-Z, 0-9, hyphen, or underscore.",
    );
  }
  const val = Math.trunc(input.discountValue);
  if (input.discountType === "percent") {
    if (val < 1 || val > 100) {
      throw new Error("Percent discount must be between 1 and 100.");
    }
  } else if (input.discountType === "fixed_inr") {
    if (val < 1 || val > 50_000) {
      throw new Error("Flat INR discount must be between ₹1 and ₹50,000.");
    }
  } else if (input.discountType === "bonus_days") {
    if (val < 1 || val > 730) {
      throw new Error("Bonus days must be between 1 and 730.");
    }
  } else {
    throw new Error("Invalid discount type.");
  }

  if (
    input.startsAt != null &&
    input.expiresAt != null &&
    input.expiresAt <= input.startsAt
  ) {
    throw new Error("Expiry time must be after start time.");
  }

  return {
    code,
    val,
    maxDiscountInr:
      input.discountType === "percent" &&
      input.maxDiscountInr != null &&
      input.maxDiscountInr > 0
        ? Math.trunc(input.maxDiscountInr)
        : null,
    applicablePlans:
      input.applicablePlans && input.applicablePlans.length > 0
        ? JSON.stringify(input.applicablePlans)
        : null,
    minOrderInr: Math.max(0, Math.trunc(input.minOrderInr ?? 0)),
    firstTimeOnly: input.firstTimeOnly ? 1 : 0,
    allowedEmailDomain: input.allowedEmailDomain?.trim().toLowerCase() || null,
    maxRedemptions:
      input.maxRedemptions != null && input.maxRedemptions > 0
        ? Math.trunc(input.maxRedemptions)
        : null,
    maxPerUser: Math.max(1, Math.min(100, Math.trunc(input.maxPerUser ?? 1))),
    startsAt: input.startsAt != null ? Math.trunc(input.startsAt) : null,
    expiresAt: input.expiresAt != null ? Math.trunc(input.expiresAt) : null,
    active: input.active === false ? 0 : 1,
    campaignTag: input.campaignTag?.trim().slice(0, 64) || null,
    note: input.note?.trim().slice(0, 240) || null,
  };
}

export async function createCouponAdmin(
  input: CreateCouponInput,
): Promise<CouponRow> {
  await ensureCouponSchema();
  const v = validateCreateCouponFields(input);
  const conflictRef = await d1First<{ code: string }>(
    "select code from referral_codes where code = ?",
    [v.code],
  );
  if (conflictRef) {
    throw new Error("This code matches an existing user referral code.");
  }
  const id = randomUUID();
  try {
    await d1Query(
      `insert into coupons(
         id, code, campaign_tag, note, discount_type, discount_value, max_discount_inr,
         applicable_plans, min_order_inr, first_time_only, allowed_email_domain,
         max_redemptions, max_per_user, starts_at, expires_at, active, created_by
       ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        v.code,
        v.campaignTag,
        v.note,
        input.discountType,
        v.val,
        v.maxDiscountInr,
        v.applicablePlans,
        v.minOrderInr,
        v.firstTimeOnly,
        v.allowedEmailDomain,
        v.maxRedemptions,
        v.maxPerUser,
        v.startsAt,
        v.expiresAt,
        v.active,
        input.createdBy,
      ],
    );
  } catch (e) {
    if (String(e).includes("UNIQUE")) {
      throw new Error(`Coupon code ${v.code} already exists.`);
    }
    throw e;
  }
  const row = await d1First<CouponRow>("select * from coupons where id = ?", [
    id,
  ]);
  if (!row) throw new Error("Failed to read created coupon.");
  return row;
}

export async function createCouponBatchAdmin(
  base: Omit<CreateCouponInput, "code"> & { prefix: string; count: number },
): Promise<CouponRow[]> {
  await ensureCouponSchema();
  const count = Math.max(2, Math.min(100, Math.trunc(base.count)));
  const cleanPrefix = normalizePromoCode(base.prefix || "PRO")
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 20);
  if (!cleanPrefix || cleanPrefix.length < 2) {
    throw new Error("Batch prefix must be at least 2 alphanumeric characters.");
  }
  const created: CouponRow[] = [];
  for (let i = 0; i < count; i++) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateRandomPromoCode(cleanPrefix, 6);
      try {
        const row = await createCouponAdmin({
          ...base,
          code,
          maxRedemptions: base.maxRedemptions ?? 1,
          maxPerUser: base.maxPerUser ?? 1,
        });
        created.push(row);
        break;
      } catch (e) {
        if (!String(e).includes("already exists") || attempt === 4) throw e;
      }
    }
  }
  return created;
}

export async function toggleCouponActiveAdmin(
  couponId: string,
  active: boolean,
): Promise<void> {
  await ensureCouponSchema();
  await d1Query(
    "update coupons set active = ?, updated_at = datetime('now') where id = ?",
    [active ? 1 : 0, couponId],
  );
}

export async function updateCouponAdmin(args: {
  couponId: string;
  note?: string | null;
  maxRedemptions?: number | null;
  maxPerUser?: number;
  expiresAt?: number | null;
  active?: boolean;
}): Promise<void> {
  await ensureCouponSchema();
  const cur = await d1First<CouponRow>("select * from coupons where id = ?", [
    args.couponId,
  ]);
  if (!cur) throw new Error("Coupon not found.");

  const nextMaxRedemptions =
    args.maxRedemptions === undefined
      ? cur.max_redemptions
      : args.maxRedemptions != null && args.maxRedemptions > 0
        ? Math.trunc(args.maxRedemptions)
        : null;
  const nextMaxPerUser =
    args.maxPerUser === undefined
      ? cur.max_per_user
      : Math.max(1, Math.min(100, Math.trunc(args.maxPerUser)));
  const nextExpiresAt =
    args.expiresAt === undefined
      ? cur.expires_at
      : args.expiresAt != null
        ? Math.trunc(args.expiresAt)
        : null;
  const nextNote =
    args.note === undefined ? cur.note : args.note?.trim().slice(0, 240) || null;
  const nextActive = args.active === undefined ? cur.active : args.active ? 1 : 0;

  await d1Query(
    `update coupons
     set note = ?, max_redemptions = ?, max_per_user = ?, expires_at = ?, active = ?,
         updated_at = datetime('now')
     where id = ?`,
    [
      nextNote,
      nextMaxRedemptions,
      nextMaxPerUser,
      nextExpiresAt,
      nextActive,
      args.couponId,
    ],
  );
}

export async function deleteCouponAdmin(couponId: string): Promise<void> {
  await ensureCouponSchema();
  const cur = await d1First<{
    current_redemptions: number;
    reserved_redemptions: number;
  }>(
    "select current_redemptions, reserved_redemptions from coupons where id = ?",
    [couponId],
  );
  if (!cur) throw new Error("Coupon not found.");
  if (cur.current_redemptions > 0 || cur.reserved_redemptions > 0) {
    throw new Error(
      "Coupons with redemptions or active checkouts cannot be deleted. Pause them instead.",
    );
  }
  await d1Query("delete from coupons where id = ?", [couponId]);
}

export async function listCouponRedemptionsAdmin(
  couponId?: string,
  limit = 50,
): Promise<CouponRedemptionRow[]> {
  await ensureCouponSchema();
  const lim = Math.max(1, Math.min(200, Math.trunc(limit)));
  if (couponId) {
    return d1Query<CouponRedemptionRow>(
      `select r.*, u.email as user_email
       from coupon_redemptions r
       left join user u on u.id = r.user_id
       where r.coupon_id = ?
       order by r.created_at desc
       limit ?`,
      [couponId, lim],
    );
  }
  return d1Query<CouponRedemptionRow>(
    `select r.*, u.email as user_email
     from coupon_redemptions r
     left join user u on u.id = r.user_id
     order by r.created_at desc
     limit ?`,
    [lim],
  );
}

export async function resolveReferralAdmin(
  referralId: string,
  decision: "approve" | "reject",
): Promise<{ ok: true; rewardedDays: number }> {
  await ensureCouponSchema();
  const ref = await d1First<ReferralRow>(
    "select * from referrals where id = ?",
    [referralId],
  );
  if (!ref) throw new Error("Referral not found.");
  if (ref.status !== "pending") {
    throw new Error(`Referral is already ${ref.status}.`);
  }

  if (decision === "reject") {
    await d1Query(
      "update referrals set status = 'rejected', flagged = 1 where id = ? and status = 'pending'",
      [referralId],
    );
    return { ok: true, rewardedDays: 0 };
  }

  const settings = await getReferralSettings();
  const bonusDays = Math.max(
    0,
    ref.referrer_bonus_days || settings.referrerBonusDays,
  );
  const claimed = await d1Query<{
    referrer_user_id: string;
    referrer_bonus_days: number;
  }>(
    `update referrals
     set status = 'rewarded',
         flagged = 0,
         referrer_bonus_days = ?,
         rewarded_at = datetime('now')
     where id = ? and status = 'pending'
     returning referrer_user_id, referrer_bonus_days`,
    [bonusDays, referralId],
  );
  if (!claimed[0]) throw new Error("Referral could not be updated.");
  if (bonusDays > 0) {
    await extendProDays(claimed[0].referrer_user_id, bonusDays);
  }
  return { ok: true, rewardedDays: bonusDays };
}

export async function getCouponAdminDashboard(): Promise<CouponAdminDashboardData> {
  await ensureCouponSchema();
  await releaseExpiredReservations();

  const [
    coupons,
    recentRedemptions,
    referralSettings,
    topReferrers,
    recentReferrals,
    refCounts,
    redemptionTotals,
  ] = await Promise.all([
    d1Query<CouponRow>(
      `select c.*,
              coalesce(sum(case when r.status = 'redeemed' then r.discount_inr else 0 end), 0) as total_discount_inr,
              coalesce(sum(case when r.status = 'redeemed' then r.bonus_days else 0 end), 0) as total_bonus_days
       from coupons c
       left join coupon_redemptions r on r.coupon_id = c.id
       group by c.id
       order by c.created_at desc`,
    ),
    listCouponRedemptionsAdmin(undefined, 50),
    getReferralSettings(),
    d1Query<TopReferrerRow>(
      `select u.id as user_id, u.email, rc.code,
              count(r.id) as invited_count,
              coalesce(sum(case when r.status = 'rewarded' then 1 else 0 end), 0) as rewarded_count,
              coalesce(sum(case when r.status = 'rewarded' then r.referrer_bonus_days else 0 end), 0) as bonus_days_earned
       from referral_codes rc
       join user u on u.id = rc.user_id
       left join referrals r on r.referrer_user_id = rc.user_id
       group by u.id, u.email, rc.code
       having invited_count > 0
       order by rewarded_count desc, invited_count desc
       limit 20`,
    ),
    d1Query<ReferralRow>(
      `select r.*, u1.email as referrer_email, u2.email as referred_email
       from referrals r
       left join user u1 on u1.id = r.referrer_user_id
       left join user u2 on u2.id = r.referred_user_id
       order by r.created_at desc
       limit 50`,
    ),
    d1First<{ pending: number; rewarded: number; days: number }>(
      `select
         coalesce(sum(case when status = 'pending' then 1 else 0 end), 0) as pending,
         coalesce(sum(case when status = 'rewarded' then 1 else 0 end), 0) as rewarded,
         coalesce(sum(case when status = 'rewarded' then referrer_bonus_days + friend_bonus_days else 0 end), 0) as days
       from referrals`,
    ),
    d1First<{ redemptions: number; discount_inr: number; bonus_days: number }>(
      `select
         count(*) as redemptions,
         coalesce(sum(discount_inr), 0) as discount_inr,
         coalesce(sum(bonus_days), 0) as bonus_days
       from coupon_redemptions
       where status = 'redeemed'`,
    ),
  ]);

  const nowSec = Math.floor(Date.now() / 1000);
  const activeCoupons = coupons.filter(
    (c) => couponStatus(c, nowSec) === "active",
  ).length;

  return {
    kpis: {
      activeCoupons,
      totalCoupons: coupons.length,
      totalRedemptions: Number(redemptionTotals?.redemptions ?? 0),
      totalDiscountInr: Number(redemptionTotals?.discount_inr ?? 0),
      pendingReferrals: Number(refCounts?.pending ?? 0),
      rewardedReferrals: Number(refCounts?.rewarded ?? 0),
      totalBonusDaysGranted:
        Number(redemptionTotals?.bonus_days ?? 0) + Number(refCounts?.days ?? 0),
    },
    coupons,
    recentRedemptions,
    referralSettings,
    topReferrers,
    recentReferrals,
  };
}
