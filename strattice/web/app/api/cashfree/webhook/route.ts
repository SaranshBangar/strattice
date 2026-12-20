import { createHash } from "node:crypto";
import { NextResponse, after } from "next/server";
import { cancelSubscription, verifyWebhook } from "@/lib/cashfree";
import { resolveTier } from "@/lib/entitlements";
import { PRO_PLANS, isCheckoutEnabled, isProPlanId } from "@/lib/pricing";
import * as q from "@/lib/queries";
import {
  releasePromoOnWebhookFailure,
  settlePromoOnWebhookPayment,
} from "@/lib/coupon-queries";
import { sendBillingEmail } from "@/lib/email";
import { reportOpsError } from "@/lib/ops";

export const runtime = "nodejs"; // needs node crypto + raw body
export const dynamic = "force-dynamic";

const MONTH = 30 * 24 * 60 * 60;

function parseEventTimeSec(body: any, headerTs: string): number {
  const rawTime =
    body?.event_time ??
    body?.data?.payment?.payment_time ??
    body?.data?.payment_details?.payment_time;
  if (typeof rawTime === "string" && rawTime) {
    const ms = Date.parse(rawTime);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  const n = Number(headerTs);
  if (Number.isFinite(n) && n > 0) {
    return headerTs.length <= 10 ? n : Math.floor(n / 1000);
  }
  return Math.floor(Date.now() / 1000);
}

function parseFiniteAmount(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseNextPeriodEnd(
  body: any,
  existingEnd: number | null | undefined,
  nowSec: number,
): number {
  const nextRaw =
    body?.data?.subscription_details?.next_schedule_date ??
    body?.data?.subscription_details?.current_period_end;
  if (typeof nextRaw === "string" && nextRaw) {
    const ms = Date.parse(nextRaw);
    if (Number.isFinite(ms) && ms / 1000 > nowSec) {
      return Math.max(existingEnd ?? 0, Math.floor(ms / 1000));
    }
  }
  return Math.max(existingEnd ?? nowSec, nowSec) + MONTH;
}

export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get("x-webhook-signature") ?? "";
  const ts = req.headers.get("x-webhook-timestamp") ?? "";
  if (!verifyWebhook(raw, sig, ts)) {
    void reportOpsError("cashfree-webhook", "Rejected webhook: invalid signature", {
      hasSig: Boolean(sig),
    }, "warn");
    return NextResponse.json({ error: "bad signature" }, { status: 401 });
  }
  if (!isCheckoutEnabled()) {
    return NextResponse.json({ ok: true, dormant: true });
  }

  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  const type: string = String(body.type ?? body.event ?? "UNKNOWN");
  const T = type.toUpperCase();

  // ---- Branch 1: One-time prepaid Cashfree PG Orders (pro_6m / pro_yearly) ----
  const orderDetails = body?.data?.order;
  if (orderDetails?.order_id && !body?.data?.subscription_details) {
    const orderId = String(orderDetails.order_id);
    const payObj = body?.data?.payment ?? {};
    const taggedUserId: string | null =
      typeof orderDetails?.order_tags?.user_id === "string"
        ? orderDetails.order_tags.user_id
        : null;
    const checkout = await q.getCheckoutByCashfreeSub(orderId);
    const userId = checkout?.user_id ?? taggedUserId;
    if (!userId) {
      return NextResponse.json({ error: "unknown order" }, { status: 404 });
    }

    const immutableRef =
      payObj?.cf_payment_id ??
      body?.event_time ??
      createHash("sha256").update(raw).digest("hex").slice(0, 24);
    const eventId = `ORDER:${type}:${orderId}:${String(immutableRef)}`;
    const shouldProcess = await q.beginBillingEvent(eventId, userId, type, raw);
    if (!shouldProcess) {
      return NextResponse.json({ ok: true, duplicate: true });
    }

    const eventTs = parseEventTimeSec(body, ts);
    try {
      if (T === "PAYMENT_SUCCESS_WEBHOOK") {
        const planIdRaw =
          checkout?.tier ?? String(orderDetails?.order_tags?.plan_id ?? "");
        const plan = isProPlanId(planIdRaw) ? PRO_PLANS[planIdRaw] : null;
        const payStatus = String(payObj?.payment_status ?? "").toUpperCase();
        const payCurrency = String(payObj?.payment_currency ?? "").toUpperCase();
        const payAmount = parseFiniteAmount(payObj?.payment_amount);
        const expectedAmount =
          checkout?.expected_amount_inr != null
            ? Number(checkout.expected_amount_inr)
            : (plan?.priceInr ?? 0);
        const totalDurationDays =
          (plan?.durationDays ?? 0) +
          Math.max(0, Number(checkout?.bonus_days ?? 0));

        if (
          !plan ||
          payStatus !== "SUCCESS" ||
          payCurrency !== "INR" ||
          payAmount === null ||
          payAmount < expectedAmount
        ) {
          await q.markBillingEventProcessed(eventId);
          return NextResponse.json({
            ok: true,
            ignored: "invalid or underpaid order",
          });
        }

        const claimedCheckout = checkout
          ? await q.claimPendingCheckout(orderId)
          : (await q.claimLegacyOrderCheckout({
                orderId,
                userId,
                tier: plan.id,
                amountInr: expectedAmount,
              }))
            ? {
                user_id: userId,
                tier: plan.id,
                status: "active",
                base_amount_inr: plan.priceInr,
                discount_inr: 0,
                expected_amount_inr: expectedAmount,
                bonus_days: 0,
                coupon_id: null,
                coupon_code: null,
                referral_id: null,
                referral_code: null,
              }
            : null;

        if (claimedCheckout) {
          const [contact, sub] = await Promise.all([
            q.getUserContact(userId),
            q.getSubscription(userId),
          ]);
          const prevSubId = sub?.cashfree_sub_id;
          await q.activatePrepaidPassFromWebhook({
            userId,
            orderId,
            durationDays: totalDurationDays,
            eventTs,
          });
          if (prevSubId) {
            after(async () => {
              await cancelSubscription(prevSubId).catch((e) =>
                console.error(
                  "[billing] failed to cancel replaced recurring sub:",
                  (e as Error).message,
                ),
              );
            });
          }
          if (contact?.email) {
            after(() =>
              sendBillingEmail(contact.email, "active", `Pro (${plan.label})`),
            );
          }
        }

        const settlement = await settlePromoOnWebhookPayment({
          orderId,
          userId,
          paidAmountInr: payAmount,
          baseAmountInr:
            claimedCheckout?.base_amount_inr ??
            checkout?.base_amount_inr ??
            plan.priceInr,
          eventTs,
        });
        if (
          settlement.referralRewarded?.referrerEmail &&
          settlement.referralRewarded.bonusDays > 0
        ) {
          const refEmail = settlement.referralRewarded.referrerEmail;
          const refDays = settlement.referralRewarded.bonusDays;
          after(() =>
            sendBillingEmail(
              refEmail,
              "active",
              `Pro (+${refDays} referral bonus days)`,
            ).catch(() => {}),
          );
        }
      } else if (
        T.includes("FAIL") ||
        T.includes("DROPPED") ||
        T.includes("CANCEL")
      ) {
        await q.markCheckoutStatus(
          orderId,
          T.includes("CANCEL") ? "cancelled" : "failed",
        );
        await releasePromoOnWebhookFailure(orderId);
      } else if (T.includes("REFUND")) {
        await q.markCheckoutStatus(orderId, "refunded");
        console.warn(`[billing] refund webhook received for order ${orderId}`);
      }

      await q.markBillingEventProcessed(eventId);
      return NextResponse.json({ ok: true });
    } catch (err) {
      await q.releaseBillingEventClaim(eventId).catch(() => {});
      await reportOpsError("cashfree-webhook", (err as Error).message, {
        eventId,
        type,
      });
      throw err;
    }
  }

  // ---- Branch 2: Cashfree Subscriptions (Monthly Pro AutoPay) ----
  const subDetails = body?.data?.subscription_details ?? {};
  const payDetails = body?.data?.payment_details ?? {};
  const subId: string | undefined =
    subDetails?.subscription_id ?? body?.data?.subscription_id;
  if (!subId) {
    return NextResponse.json({ ok: true, ignored: "no subscription_id" });
  }

  const taggedUserId: string | null =
    typeof subDetails?.subscription_tags?.user_id === "string"
      ? subDetails.subscription_tags.user_id
      : null;
  const userId = (await q.userIdByCashfreeSub(subId)) ?? taggedUserId;
  if (!userId) {
    // Return 404 so Cashfree retries if checkout write is still propagating.
    return NextResponse.json({ error: "unknown subscription" }, { status: 404 });
  }

  // Key idempotency on immutable Cashfree payload fields (never the retry header ts).
  const immutableRef =
    payDetails?.cf_payment_id ??
    payDetails?.payment_id ??
    body?.event_time ??
    createHash("sha256").update(raw).digest("hex").slice(0, 24);
  const eventId = `${type}:${subId}:${String(immutableRef)}`;

  const shouldProcess = await q.beginBillingEvent(eventId, userId, type, raw);
  if (!shouldProcess) {
    return NextResponse.json({ ok: true, duplicate: true });
  }

  const eventTs = parseEventTimeSec(body, ts);
  const nowSec = Math.floor(Date.now() / 1000);
  const [contact, sub, checkout] = await Promise.all([
    q.getUserContact(userId),
    q.getSubscription(userId),
    q.getCheckoutByCashfreeSub(subId),
  ]);
  const email = contact?.email ?? null;
  const targetTierName =
    checkout?.tier ??
    (typeof subDetails?.subscription_tags?.tier === "string"
      ? subDetails.subscription_tags.tier
      : null) ??
    sub?.tier ??
    "free";

  // Reject out-of-order stale webhooks for the already-active subscription.
  if (
    sub?.cashfree_sub_id === subId &&
    sub.last_event_ts != null &&
    eventTs > 0 &&
    eventTs < sub.last_event_ts
  ) {
    await q.markBillingEventProcessed(eventId);
    return NextResponse.json({ ok: true, ignored: "stale event" });
  }

  try {
    if (
      T === "SUBSCRIPTION_PAYMENT_SUCCESS" ||
      (T.includes("PAYMENT") && T.includes("SUCCESS"))
    ) {
      const payType = String(payDetails?.payment_type ?? "").toUpperCase();
      const payStatus = String(payDetails?.payment_status ?? "").toUpperCase();
      const payCurrency = String(
        payDetails?.payment_currency ?? "",
      ).toUpperCase();
      const payAmount = parseFiniteAmount(payDetails?.payment_amount);
      const tierSpec = resolveTier(targetTierName);

      // Ignore ₹1 mandate authorization pings; only real CHARGE payments activate tiers.
      if (payType === "AUTH") {
        await q.markBillingEventProcessed(eventId);
        return NextResponse.json({ ok: true, ignored: "auth charge" });
      }
      if (
        payStatus !== "SUCCESS" ||
        payCurrency !== "INR" ||
        tierSpec.priceInr <= 0 ||
        payAmount === null ||
        payAmount < tierSpec.priceInr
      ) {
        await q.markBillingEventProcessed(eventId);
        return NextResponse.json({
          ok: true,
          ignored: "insufficient or invalid payment",
        });
      }

      const prevSubId = sub?.cashfree_sub_id;
      const periodEnd = parseNextPeriodEnd(body, sub?.period_end, nowSec);
      await q.activateSubscriptionFromWebhook({
        userId,
        cashfreeSubId: subId,
        tier: tierSpec.name,
        periodEndUnix: periodEnd,
        eventTs,
      });
      const settlement = await settlePromoOnWebhookPayment({
        orderId: subId,
        userId,
        paidAmountInr: payAmount,
        baseAmountInr: tierSpec.priceInr,
        eventTs,
      });
      if (
        settlement.referralRewarded?.referrerEmail &&
        settlement.referralRewarded.bonusDays > 0
      ) {
        const refEmail = settlement.referralRewarded.referrerEmail;
        const refDays = settlement.referralRewarded.bonusDays;
        after(() =>
          sendBillingEmail(
            refEmail,
            "active",
            `Pro (+${refDays} referral bonus days)`,
          ).catch(() => {}),
        );
      }
      if (prevSubId && prevSubId !== subId) {
        after(async () => {
          await cancelSubscription(prevSubId).catch((e) =>
            console.error(
              "[billing] failed to cancel replaced sub:",
              (e as Error).message,
            ),
          );
        });
      }
      if (email) after(() => sendBillingEmail(email, "active", tierSpec.name));
    } else if (
      T.includes("PAYMENT") &&
      (T.includes("FAIL") || T.includes("DECLINE"))
    ) {
      if (sub?.cashfree_sub_id === subId) {
        await q.setSubscriptionStatus(subId, "past_due", undefined, eventTs);
        if (email) after(() => sendBillingEmail(email, "failed", sub.tier));
      } else if (checkout) {
        await q.markCheckoutStatus(subId, "failed");
      }
    } else if (T.includes("CANCEL")) {
      if (sub?.cashfree_sub_id === subId) {
        await q.setSubscriptionStatus(subId, "cancelled", undefined, eventTs);
        if (email) after(() => sendBillingEmail(email, "cancelled", sub.tier));
      } else if (checkout) {
        await q.markCheckoutStatus(subId, "cancelled");
      }
    } else if (T.includes("EXPIR")) {
      if (sub?.cashfree_sub_id === subId) {
        await q.setSubscriptionStatus(subId, "expired", null, eventTs);
        if (email) after(() => sendBillingEmail(email, "expired", sub.tier));
      } else if (checkout) {
        await q.markCheckoutStatus(subId, "expired");
      }
    }

    await q.markBillingEventProcessed(eventId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    await q.releaseBillingEventClaim(eventId).catch(() => {});
    await reportOpsError("cashfree-webhook", (err as Error).message, {
      eventId,
      type,
    });
    throw err;
  }
}
