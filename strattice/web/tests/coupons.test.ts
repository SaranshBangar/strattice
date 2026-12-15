import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const tempDbPath = vi.hoisted(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const osMod = require("node:os") as typeof import("node:os");
  const pathMod = require("node:path") as typeof import("node:path");
  /* eslint-enable @typescript-eslint/no-require-imports */
  delete process.env.CF_ACCOUNT_ID;
  delete process.env.CF_D1_DATABASE_ID;
  delete process.env.CF_API_TOKEN;
  const p = pathMod.join(
    osMod.tmpdir(),
    `strattice-coupons-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`,
  );
  process.env.D1_LOCAL_PATH = p;
  return p;
});

vi.mock("server-only", () => ({}));

import {
  canonicalizeEmail,
  computeCouponDiscount,
  computeReferralDiscount,
  couponStatus,
  couponsToCsv,
  DEFAULT_REFERRAL_SETTINGS,
  formatCouponBenefit,
  isValidPromoCodeFormat,
  normalizePromoCode,
  validateCouponEligibility,
  type CouponRow,
} from "../lib/coupons";
import { d1Query } from "../lib/d1";
import * as q from "../lib/queries";
import {
  bindReferralFromCookie,
  createCouponAdmin,
  createCouponBatchAdmin,
  deleteCouponAdmin,
  evaluatePromoForUser,
  getCouponAdminDashboard,
  getOrCreateReferralCode,
  redeemCompedCouponOrder,
  releaseExpiredReservations,
  releasePromoOnWebhookFailure,
  releaseUserReservationsBeforeDelete,
  reservePromoForOrder,
  resolveReferralAdmin,
  settlePromoOnWebhookPayment,
  trySettleReferralAfterTrade,
} from "../lib/coupon-queries";

function makeCouponFixture(overrides: Partial<CouponRow> = {}): CouponRow {
  return {
    id: "c1",
    code: "SAVE25",
    campaign_tag: null,
    note: null,
    discount_type: "percent",
    discount_value: 25,
    max_discount_inr: null,
    applicable_plans: null,
    min_order_inr: 0,
    first_time_only: 0,
    allowed_email_domain: null,
    max_redemptions: null,
    current_redemptions: 0,
    reserved_redemptions: 0,
    max_per_user: 1,
    starts_at: null,
    expires_at: null,
    active: 1,
    created_by: "admin@strattice.in",
    created_at: "2026-12-06 00:00:00",
    updated_at: "2026-12-06 00:00:00",
    ...overrides,
  };
}

describe("pure coupon and referral rules", () => {
  it("normalizes and validates promo code formats", () => {
    expect(normalizePromoCode("  launch 25 \n")).toBe("LAUNCH25");
    expect(isValidPromoCodeFormat("LAUNCH25")).toBe(true);
    expect(isValidPromoCodeFormat("STR-7K9P2X")).toBe(true);
    expect(isValidPromoCodeFormat("AB")).toBe(false);
    expect(isValidPromoCodeFormat("-BAD")).toBe(false);
    expect(isValidPromoCodeFormat("BAD CODE")).toBe(false);
  });

  it("canonicalizes Gmail dots and +tags while preserving domain semantics", () => {
    expect(canonicalizeEmail("A.r.jun+test@gmail.com")).toBe("arjun@gmail.com");
    expect(canonicalizeEmail("arjun@googlemail.com")).toBe("arjun@gmail.com");
    expect(canonicalizeEmail("founder+promo@Strattice.in")).toBe(
      "founder@strattice.in",
    );
  });

  it("computes percent, capped percent, 100% comp, fixed INR, bonus days, and referral math", () => {
    expect(
      computeCouponDiscount(
        makeCouponFixture({ discount_type: "percent", discount_value: 25 }),
        1499,
      ),
    ).toEqual({
      baseAmountInr: 1499,
      discountInr: 375,
      finalAmountInr: 1124,
      bonusDays: 0,
      isFreeComp: false,
    });

    expect(
      computeCouponDiscount(
        makeCouponFixture({
          discount_type: "percent",
          discount_value: 50,
          max_discount_inr: 300,
        }),
        1499,
      ),
    ).toEqual({
      baseAmountInr: 1499,
      discountInr: 300,
      finalAmountInr: 1199,
      bonusDays: 0,
      isFreeComp: false,
    });

    expect(
      computeCouponDiscount(
        makeCouponFixture({ discount_type: "percent", discount_value: 100 }),
        1499,
      ),
    ).toEqual({
      baseAmountInr: 1499,
      discountInr: 1499,
      finalAmountInr: 0,
      bonusDays: 0,
      isFreeComp: true,
    });

    expect(
      computeCouponDiscount(
        makeCouponFixture({ discount_type: "fixed_inr", discount_value: 500 }),
        199,
      ),
    ).toEqual({
      baseAmountInr: 199,
      discountInr: 199,
      finalAmountInr: 0,
      bonusDays: 0,
      isFreeComp: true,
    });

    expect(
      computeCouponDiscount(
        makeCouponFixture({ discount_type: "bonus_days", discount_value: 45 }),
        999,
      ),
    ).toEqual({
      baseAmountInr: 999,
      discountInr: 0,
      finalAmountInr: 999,
      bonusDays: 45,
      isFreeComp: false,
    });

    expect(
      computeReferralDiscount(
        { ...DEFAULT_REFERRAL_SETTINGS, friendDiscountPct: 15, friendBonusDays: 7 },
        999,
      ),
    ).toEqual({
      baseAmountInr: 999,
      discountInr: 150,
      finalAmountInr: 849,
      bonusDays: 7,
    });
  });

  it("enforces all eligibility constraints and derives status accurately", () => {
    const now = 1_800_000_000;
    const baseCtx = {
      planId: "pro_yearly" as const,
      baseAmountInr: 1499,
      userEmail: "alice@example.com",
      userUsedCount: 0,
      isFirstTimeBuyer: true,
      nowSec: now,
    };

    expect(
      validateCouponEligibility(makeCouponFixture({ active: 0 }), baseCtx).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ starts_at: now + 60 }),
        baseCtx,
      ).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ expires_at: now - 1 }),
        baseCtx,
      ).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ max_redemptions: 5, current_redemptions: 5 }),
        baseCtx,
      ).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({
          max_redemptions: 5,
          current_redemptions: 4,
          reserved_redemptions: 1,
        }),
        baseCtx,
      ).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(makeCouponFixture(), {
        ...baseCtx,
        userUsedCount: 1,
      }).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ applicable_plans: JSON.stringify(["pro_monthly"]) }),
        baseCtx,
      ).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ min_order_inr: 2000 }),
        baseCtx,
      ).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ first_time_only: 1 }),
        { ...baseCtx, isFirstTimeBuyer: false },
      ).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ allowed_email_domain: "strattice.in" }),
        baseCtx,
      ).ok,
    ).toBe(false);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ allowed_email_domain: "@example.com" }),
        baseCtx,
      ).ok,
    ).toBe(true);
    expect(
      validateCouponEligibility(
        makeCouponFixture({ allowed_email_domain: "example.com" }),
        baseCtx,
      ).ok,
    ).toBe(true);

    expect(couponStatus(makeCouponFixture({ active: 0 }), now)).toBe("paused");
    expect(
      couponStatus(makeCouponFixture({ expires_at: now }), now),
    ).toBe("expired");
    expect(
      couponStatus(makeCouponFixture({ starts_at: now + 10 }), now),
    ).toBe("scheduled");
    expect(
      couponStatus(
        makeCouponFixture({ max_redemptions: 2, current_redemptions: 2 }),
        now,
      ),
    ).toBe("exhausted");
    expect(couponStatus(makeCouponFixture(), now)).toBe("active");
  });

  it("formats benefits and neutralizes CSV injection in batch exports", () => {
    expect(
      formatCouponBenefit(
        makeCouponFixture({
          discount_type: "percent",
          discount_value: 20,
          max_discount_inr: 250,
        }),
      ),
    ).toBe("20% off (up to ₹250)");
    const csv = couponsToCsv([
      { code: "STR-1234", benefit: "=20% off", campaign_tag: "+evil" },
    ]);
    expect(csv).toContain("'=20% off");
    expect(csv).toContain("'+evil");
  });
});

describe("SQLite integration: reservations, races, comped orders, and referrals", () => {
  const nowSec = Math.floor(Date.now() / 1000);

  beforeAll(async () => {
    const users = [
      { id: "u_referrer", email: "saransh@strattice.in" },
      { id: "u_alias", email: "saransh+alt@strattice.in" },
      { id: "u_buyer1", email: "buyer1@example.com" },
      { id: "u_buyer2", email: "buyer2@example.com" },
      { id: "u_buyer3", email: "buyer3@example.com" },
    ];
    for (const u of users) {
      await d1Query(
        `insert or ignore into user(id, name, email, emailVerified, createdAt, updatedAt)
         values (?, ?, ?, 1, ?, ?)`,
        [u.id, u.id, u.email, nowSec, nowSec],
      );
    }
  });

  afterAll(() => {
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        fs.unlinkSync(tempDbPath + suffix);
      } catch {
        // Ignore cleanup errors.
      }
    }
  });

  it("creates single and batch coupons, enforces delete safety, and handles reserve -> fail -> retry -> settle", async () => {
    const coupon = await createCouponAdmin({
      code: "PRO20",
      campaignTag: "launch",
      discountType: "percent",
      discountValue: 20,
      maxPerUser: 1,
      maxRedemptions: 2,
      createdBy: "admin@strattice.in",
    });

    await expect(
      deleteCouponAdmin(coupon.id),
    ).resolves.toBeUndefined();

    const c2 = await createCouponAdmin({
      code: "PRO20",
      campaignTag: "launch",
      discountType: "percent",
      discountValue: 20,
      maxPerUser: 1,
      maxRedemptions: 1,
      createdBy: "admin@strattice.in",
    });

    // Reserve for buyer1 -> blocks second concurrent reservation from buyer1 AND buyer2 (max_redemptions=1).
    const r1 = await reservePromoForOrder({
      orderId: "ord_test_1",
      userId: "u_buyer1",
      userEmail: "buyer1@example.com",
      planId: "pro_yearly",
      rawCode: "PRO20",
    });
    expect(r1.finalAmountInr).toBe(1199);

    await expect(
      reservePromoForOrder({
        orderId: "ord_test_1_dup",
        userId: "u_buyer1",
        userEmail: "buyer1@example.com",
        planId: "pro_yearly",
        rawCode: "PRO20",
      }),
    ).rejects.toThrow();

    await expect(
      reservePromoForOrder({
        orderId: "ord_test_2",
        userId: "u_buyer2",
        userEmail: "buyer2@example.com",
        planId: "pro_yearly",
        rawCode: "PRO20",
      }),
    ).rejects.toThrow(/reserved/i);

    // Deleting a coupon with reserved uses must fail.
    await expect(deleteCouponAdmin(c2.id)).rejects.toThrow(/cannot be deleted/i);

    // Webhook payment failure releases buyer1's slot + global capacity.
    await releasePromoOnWebhookFailure("ord_test_1");

    // Buyer1 can now retry with a new order and settle successfully.
    await reservePromoForOrder({
      orderId: "ord_test_1_retry",
      userId: "u_buyer1",
      userEmail: "buyer1@example.com",
      planId: "pro_yearly",
      rawCode: "PRO20",
    });

    await settlePromoOnWebhookPayment({
      orderId: "ord_test_1_retry",
      userId: "u_buyer1",
      paidAmountInr: 1199,
      eventTs: nowSec,
    });

    const after = await evaluatePromoForUser({
      userId: "u_buyer2",
      userEmail: "buyer2@example.com",
      planId: "pro_yearly",
      rawCode: "PRO20",
    });
    expect(after.ok).toBe(false);
    if (!after.ok) expect(after.error).toMatch(/limit/i);

    const batch = await createCouponBatchAdmin({
      prefix: "VIP",
      count: 3,
      discountType: "bonus_days",
      discountValue: 14,
      createdBy: "admin@strattice.in",
    });
    expect(batch).toHaveLength(3);
    expect(new Set(batch.map((b) => b.code)).size).toBe(3);
  });

  it("expires stale reservations after TTL", async () => {
    const c = await createCouponAdmin({
      code: "TTLTEST",
      discountType: "fixed_inr",
      discountValue: 100,
      maxRedemptions: 1,
      maxPerUser: 1,
      createdBy: "admin@strattice.in",
    });

    const past = nowSec - 3600;
    await reservePromoForOrder({
      orderId: "ord_stale_1",
      userId: "u_buyer2",
      userEmail: "buyer2@example.com",
      planId: "pro_monthly",
      rawCode: c.code,
      nowSec: past,
    });

    const released = await releaseExpiredReservations(nowSec);
    expect(released).toBeGreaterThanOrEqual(1);

    const evalBuyer3 = await evaluatePromoForUser({
      userId: "u_buyer3",
      userEmail: "buyer3@example.com",
      planId: "pro_monthly",
      rawCode: c.code,
      nowSec,
    });
    expect(evalBuyer3.ok).toBe(true);
  });

  it("activates 100%-off comped coupons immediately and refuses referral self-abuse", async () => {
    await createCouponAdmin({
      code: "FREE100",
      discountType: "percent",
      discountValue: 100,
      maxPerUser: 1,
      maxRedemptions: 5,
      createdBy: "admin@strattice.in",
    });

    const refCode = await getOrCreateReferralCode("u_referrer");
    expect(refCode).toMatch(/^STR-[A-Z0-9]{6}$/);

    // Self-referral and +alias self-referral are both rejected.
    const selfEval = await evaluatePromoForUser({
      userId: "u_referrer",
      userEmail: "saransh@strattice.in",
      planId: "pro_yearly",
      rawCode: refCode,
    });
    expect(selfEval.ok).toBe(false);

    const aliasEval = await evaluatePromoForUser({
      userId: "u_alias",
      userEmail: "saransh+alt@strattice.in",
      planId: "pro_yearly",
      rawCode: refCode,
    });
    expect(aliasEval.ok).toBe(false);

    // Legitimate friend signs up with referral cookie, then redeems a 100%-off comp coupon.
    // A ₹0 comp order MUST NOT trigger a referral reward for u_referrer.
    const bound = await bindReferralFromCookie({
      userId: "u_buyer2",
      userEmail: "buyer2@example.com",
      rawCode: refCode,
      rawIp: "203.0.113.5",
    });
    expect(bound).toBe(true);

    const comp = await redeemCompedCouponOrder({
      userId: "u_buyer2",
      userEmail: "buyer2@example.com",
      planId: "pro_monthly",
      rawCode: "FREE100",
    });
    expect(comp.totalDays).toBe(30);
    const tierBuyer2 = await q.effectiveTier("u_buyer2");
    expect(tierBuyer2.name).toBe("pro");

    // Second comp attempt with same code fails.
    await expect(
      redeemCompedCouponOrder({
        userId: "u_buyer2",
        userEmail: "buyer2@example.com",
        planId: "pro_monthly",
        rawCode: "FREE100",
      }),
    ).rejects.toThrow();

    // Buyer3 applies referrer's code on a paid PG order and settles -> u_referrer gets +30 Pro days!
    const preRefSub = await q.getSubscription("u_referrer");
    expect(preRefSub).toBeNull();

    // Give referrer an existing AutoPay mandate first to ensure referral bonus preserves cashfree_sub_id.
    await q.activateSubscriptionFromWebhook({
      userId: "u_referrer",
      cashfreeSubId: "sub_existing_mandate",
      tier: "pro",
      periodEndUnix: nowSec + 10 * 86400,
      eventTs: nowSec,
    });

    const refReserve = await reservePromoForOrder({
      orderId: "ord_ref_paid_1",
      userId: "u_buyer3",
      userEmail: "buyer3@example.com",
      planId: "pro_6m",
      rawCode: refCode,
      rawIp: "198.51.100.8",
    });
    expect(refReserve.kind).toBe("referral");
    expect(refReserve.finalAmountInr).toBe(849); // 999 - 15% (150)

    const settlement1 = await settlePromoOnWebhookPayment({
      orderId: "ord_ref_paid_1",
      userId: "u_buyer3",
      paidAmountInr: 849,
      eventTs: nowSec,
    });
    // Trade-after-key-link gate: buyer3 has not linked keys or traded yet, so reward stays pending!
    expect(settlement1.referralRewarded).toBeNull();

    // Even a trade recorded BEFORE keys were linked must NOT qualify.
    await d1Query(
      `insert into trades(id, user_id, client_order_id, strategy, market, side, qty, price, notional, status, dry_run, realized_pnl, tds, ts)
       values ('tr_pre_key', 'u_buyer3', 'cid_pre', 'bb_breakout', 'I-BTC_INR', 'buy', 0.001, 5000000, 5000, 'dry_run', 1, 0, 0, '2020-01-01T00:00:00Z')`,
    );
    await d1Query(
      `insert into exchange_credentials(user_id, api_key_enc, secret_enc, key_label, exchange, created_at)
       values ('u_buyer3', 'enc_k', 'enc_s', 'default', 'coindcx', '2025-01-01 00:00:00')`,
    );
    const earlyTradeAttempt = await trySettleReferralAfterTrade("u_buyer3");
    expect(earlyTradeAttempt.referralRewarded).toBeNull();

    // Now buyer3 executes 1 trade AFTER linking keys -> referrer gets +30 Pro days!
    await d1Query(
      `insert into trades(id, user_id, client_order_id, strategy, market, side, qty, price, notional, status, dry_run, realized_pnl, tds, ts)
       values ('tr_post_key', 'u_buyer3', 'cid_post', 'bb_breakout', 'I-BTC_INR', 'buy', 0.001, 5000000, 5000, 'dry_run', 1, 0, 0, '2025-01-02 00:00:00')`,
    );
    const settledAfterTrade = await trySettleReferralAfterTrade("u_buyer3");
    expect(settledAfterTrade.referralRewarded?.referrerUserId).toBe("u_referrer");
    expect(settledAfterTrade.referralRewarded?.bonusDays).toBe(30);

    // Referrer's existing AutoPay sub_id stayed intact AND period_end grew by 30 days.
    const postRefSub = await q.getSubscription("u_referrer");
    expect(postRefSub?.cashfree_sub_id).toBe("sub_existing_mandate");
    expect(postRefSub?.period_end).toBe(nowSec + 40 * 86400);

    // Replay of webhook settlement or repeat trade settlement never double-credits referrer.
    const settlement2 = await settlePromoOnWebhookPayment({
      orderId: "ord_ref_paid_1",
      userId: "u_buyer3",
      paidAmountInr: 849,
      eventTs: nowSec,
    });
    expect(settlement2.referralRewarded).toBeNull();
    const tradeReplay = await trySettleReferralAfterTrade("u_buyer3");
    expect(tradeReplay.referralRewarded).toBeNull();
    const afterReplaySub = await q.getSubscription("u_referrer");
    expect(afterReplaySub?.period_end).toBe(nowSec + 40 * 86400);

    // Admin approve/reject sanity on remaining pending referral (u_buyer2's unrewarded ref).
    const dash = await getCouponAdminDashboard();
    const pendingRow = dash.recentReferrals.find(
      (r) => r.referred_user_id === "u_buyer2" && r.status === "pending",
    );
    expect(pendingRow).toBeTruthy();
    if (pendingRow) {
      await resolveReferralAdmin(pendingRow.id, "reject");
    }
  });

  it("handles atomic checkout claim, billing lease, monthly referral ₹199 base, late redemption, and account-delete cleanup", async () => {
    const refCode = await getOrCreateReferralCode("u_referrer");
    await d1Query(
      `insert or ignore into user(id, name, email, emailVerified, createdAt, updatedAt)
       values ('u_monthly_ref', 'm', 'monthly@example.com', 1, ?, ?)`,
      [nowSec, nowSec],
    );

    // 1. Monthly referral (₹199 base - 15% = ₹169 paid) must still credit referrer!
    const mReserve = await reservePromoForOrder({
      orderId: "ord_monthly_ref_1",
      userId: "u_monthly_ref",
      userEmail: "monthly@example.com",
      planId: "pro_monthly",
      rawCode: refCode,
      rawIp: "198.51.100.77",
    });
    expect(mReserve.finalAmountInr).toBe(169);

    // Second concurrent referral checkout by same user is rejected.
    await expect(
      reservePromoForOrder({
        orderId: "ord_monthly_ref_2",
        userId: "u_monthly_ref",
        userEmail: "monthly@example.com",
        planId: "pro_yearly",
        rawCode: refCode,
        rawIp: "198.51.100.77",
      }),
    ).rejects.toThrow(/active referral checkout/i);

    // Atomic checkout claim succeeds once and rejects duplicates.
    const c1 = await q.claimPendingCheckout("ord_monthly_ref_1");
    expect(c1?.expected_amount_inr).toBe(169);
    const c2 = await q.claimPendingCheckout("ord_monthly_ref_1");
    expect(c2).toBeNull();

    // User who already linked keys + placed a trade after key link settles immediately on payment!
    await d1Query(
      `insert into exchange_credentials(user_id, api_key_enc, secret_enc, key_label, exchange, created_at)
       values ('u_monthly_ref', 'enc_k', 'enc_s', 'default', 'coindcx', '2025-01-01 00:00:00')`,
    );
    await d1Query(
      `insert into trades(id, user_id, client_order_id, strategy, market, side, qty, price, notional, status, dry_run, realized_pnl, tds, ts)
       values ('tr_monthly', 'u_monthly_ref', 'cid_monthly', 'bb_breakout', 'I-BTC_INR', 'buy', 0.001, 5000000, 5000, 'placed', 0, 0, 0, '2025-01-02 00:00:00')`,
    );

    const mSettle = await settlePromoOnWebhookPayment({
      orderId: "ord_monthly_ref_1",
      userId: "u_monthly_ref",
      paidAmountInr: 169,
      baseAmountInr: 199,
      eventTs: nowSec,
    });
    expect(mSettle.referralRewarded?.bonusDays).toBe(30);

    // 2. Atomic billing event lease: concurrent duplicate returns false until released/processed.
    const evId = `ORDER:PAYMENT_SUCCESS_WEBHOOK:ev_${Date.now()}`;
    expect(await q.beginBillingEvent(evId, "u_monthly_ref", "PAYMENT_SUCCESS_WEBHOOK", "{}")).toBe(true);
    expect(await q.beginBillingEvent(evId, "u_monthly_ref", "PAYMENT_SUCCESS_WEBHOOK", "{}")).toBe(false);
    await q.releaseBillingEventClaim(evId);
    expect(await q.beginBillingEvent(evId, "u_monthly_ref", "PAYMENT_SUCCESS_WEBHOOK", "{}")).toBe(true);
    await q.markBillingEventProcessed(evId);
    expect(await q.beginBillingEvent(evId, "u_monthly_ref", "PAYMENT_SUCCESS_WEBHOOK", "{}")).toBe(false);

    // 3. Late payment after reservation expiry falls back to late_redeemed without colliding on user_slot=0.
    const lateCoupon = await createCouponAdmin({
      code: "LATE50",
      discountType: "fixed_inr",
      discountValue: 50,
      maxPerUser: 1,
      maxRedemptions: 5,
      createdBy: "admin@strattice.in",
    });
    await reservePromoForOrder({
      orderId: "ord_late_1",
      userId: "u_buyer3",
      userEmail: "buyer3@example.com",
      planId: "pro_monthly",
      rawCode: lateCoupon.code,
      nowSec: nowSec - 3600,
    });
    await releaseExpiredReservations(nowSec);
    await reservePromoForOrder({
      orderId: "ord_late_2",
      userId: "u_buyer3",
      userEmail: "buyer3@example.com",
      planId: "pro_monthly",
      rawCode: lateCoupon.code,
      nowSec,
    });
    await settlePromoOnWebhookPayment({
      orderId: "ord_late_1",
      userId: "u_buyer3",
      paidAmountInr: 149,
      baseAmountInr: 199,
      eventTs: nowSec,
    });
    const lateRows = await d1Query<{ status: string }>(
      "select status from coupon_redemptions where order_id = 'ord_late_1'",
    );
    expect(lateRows[0]?.status).toBe("late_redeemed");

    // 4. Account deletion reservation cleanup decrements reserved_redemptions cleanly.
    await releaseUserReservationsBeforeDelete("u_buyer3");
    const cAfterDel = await d1Query<{ reserved_redemptions: number }>(
      "select reserved_redemptions from coupons where id = ?",
      [lateCoupon.id],
    );
    expect(cAfterDel[0]?.reserved_redemptions).toBe(0);
  });
});
