"use server";
import { randomUUID } from "crypto";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getUser, requireUserId, requireAdmin } from "@/lib/session";
import * as q from "@/lib/queries";
import { rateLimitStore } from "@/lib/rate-limit-store";
import {
  type CouponRedemptionRow,
  type CouponRow,
  type DiscountType,
  type PromoPreviewResult,
  type ReferralSettings,
} from "@/lib/coupons";
import {
  createCouponAdmin,
  createCouponBatchAdmin,
  deleteCouponAdmin,
  evaluatePromoForUser,
  listCouponRedemptionsAdmin,
  redeemCompedCouponOrder,
  releasePromoOnWebhookFailure,
  reservePromoForOrder,
  resolveReferralAdmin,
  toggleCouponActiveAdmin,
  updateCouponAdmin,
  updateReferralSettingsAdmin,
} from "@/lib/coupon-queries";
import { clearOpsErrors, dismissOpsError, logAdminAudit } from "@/lib/ops";
import {
  verifyExchangeCredentials,
  type CredentialVerification,
} from "@/lib/exchange-verify";
import { rotateWebhookToken, setWebhookEnabled } from "@/lib/webhooks";
import { bindReferralCookieIfPresent } from "@/lib/referral-cookie";
import {
  createPrepaidOrder,
  createSubscription,
  cancelSubscription,
  cashfreeMode,
} from "@/lib/cashfree";
import {
  PAID_TIERS,
  TIERS,
  ACTIVE_TEMPLATES,
  EXPERIMENTAL_TEMPLATES,
  isShortCapable,
  type TierName,
  type PickableTemplate,
} from "@/lib/entitlements";
import {
  FOUNDING_PRO_UNTIL_UNIX,
  FREE_MAX_ACTIVE,
  PRO_PLANS,
  isCheckoutEnabled,
  isFreeStarterTemplate,
  isPricingEnforced,
  isProPlanId,
  isProTier,
  type ProPlanId,
} from "@/lib/pricing";
import { sanitizeParams } from "@/lib/strategy-sim";
import { GO_LIVE_PHRASE } from "@/lib/risk";
import { sanitizeCustomDef } from "@/lib/custom-strategy";
import { encrypt } from "@/lib/crypto";
import {
  getRedactedEmailOverview,
  isValidEmailAddress,
  sendAdminEmailBatch,
  sendAdminTestEmail,
  sendOpsAlertEmail,
  sendWeeklyFounderDigestEmail,
  type RedactedEmailOverview,
} from "@/lib/email";
import {
  isDisallowedHost,
  sanitizeEmailHeader,
  validateAdminEmailContent,
  validateWebhookUrl,
  type AdminEmailFilter,
  type EmailProvider,
} from "@/lib/email-admin";
import { sendApiKeyEmail } from "@/lib/email";
import { sendTelegram, telegramConfigured, bullets } from "@/lib/telegram";
import { isCurrencyCode } from "@/lib/currencies";
import { isStatWindow } from "@/lib/stat-window";
import {
  DEFAULT_EXCHANGE,
  EXCHANGE_META,
  isExchange,
  marketFor,
  type Exchange,
} from "@/lib/exchanges";

export async function saveCredentialsAction(
  formData: FormData,
): Promise<
  | { ok: true; verification: CredentialVerification }
  | { ok: false; error: string; unauthenticated?: boolean }
> {
  const user = await getUser();
  if (!user) {
    return {
      ok: false,
      error: "Your session expired. Please sign in again to save your keys.",
      unauthenticated: true,
    };
  }
  const credLim = await rateLimitStore.consume(`creds:${user.id}`, {
    window: 600,
    max: 15,
  });
  if (!credLim.allowed) {
    return {
      ok: false,
      error: "Too many credential updates. Wait a few minutes before retrying.",
    };
  }
  const apiKey = String(formData.get("apiKey") || "").trim();
  const secret = String(formData.get("secret") || "").trim();
  const label = String(formData.get("label") || "default")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim()
    .slice(0, 64);
  const exchangeRaw = String(formData.get("exchange") || DEFAULT_EXCHANGE);
  if (!isExchange(exchangeRaw)) {
    return { ok: false, error: "Choose CoinDCX or Binance." };
  }
  const exchange: Exchange = exchangeRaw;
  if (!apiKey || !secret) {
    return { ok: false, error: "API key and secret required" };
  }
  if (apiKey.length > 256 || secret.length > 256) {
    return { ok: false, error: "That doesn't look like an exchange API key." };
  }
  try {
    const current = await q.credentialsLinked(user.id);
    const switching = current.linked && current.exchange !== exchange;
    if (switching) {
      // The engine manages positions on ONE venue: a position opened on the old
      // exchange can't be exited through the new one's keys, so refuse the switch
      // until the book is flat - and drop back to DRY_RUN, so real-money trading on
      // the new venue needs its own go-live confirmation.
      const open = await q.openPositions(user.id);
      if (open.length) {
        return {
          ok: false,
          error: `Close your ${open.length} open position${open.length === 1 ? "" : "s"} on ${EXCHANGE_META[current.exchange].label} before switching to ${EXCHANGE_META[exchange].label}.`,
        };
      }
      await q.setBotState(user.id, { live: false });
    }
    await q.saveCredentials(user.id, apiKey, secret, label, exchange);
    // Strategies added before any key is linked are CoinDCX-shaped (the default venue),
    // so a first CoinDCX link keeps them as-is - including CoinDCX's own USDT pairs.
    if (switching || (!current.linked && exchange !== DEFAULT_EXCHANGE))
      await q.remapStrategyMarkets(user.id, exchange);
    await bindReferralCookieIfPresent({ id: user.id, email: user.email });
    const verification = await verifyExchangeCredentials(exchange, apiKey, secret);
    const mailLimit = await rateLimitStore.consume(`apikey-mail:${user.id}`, {
      window: 3600,
      max: 5,
    });
    if (mailLimit.allowed) {
      await sendApiKeyEmail(
        user.email,
        label || "default",
        EXCHANGE_META[exchange].label,
      );
    }
    revalidatePath("/account");
    revalidatePath("/strategies");
    revalidatePath("/dashboard");
    revalidatePath("/billing");
    return { ok: true, verification };
  } catch (err) {
    console.error("[saveCredentialsAction]", err);
    return {
      ok: false,
      error: "Could not save API keys right now. Please try again.",
    };
  }
}

export async function removeCredentialsAction(): Promise<
  { ok: true } | { ok: false; error: string; unauthenticated?: boolean }
> {
  const user = await getUser();
  if (!user) {
    return {
      ok: false,
      error: "Your session expired. Please sign in again.",
      unauthenticated: true,
    };
  }
  try {
    await q.setBotState(user.id, { active: false, live: false });
    await q.deleteCredentials(user.id);
    revalidatePath("/account");
    revalidatePath("/strategies");
    revalidatePath("/dashboard");
    return { ok: true };
  } catch (err) {
    console.error("[removeCredentialsAction]", err);
    return {
      ok: false,
      error: "Could not remove API keys right now. Please try again.",
    };
  }
}

// Validate + sanitize one (template, market, rawParams) into an insert-ready row.
// params are user input: re-validate server-side regardless of what the UI enforced.
function prepareStrategyInsert(
  template: string,
  marketRaw: string,
  rawParams: unknown,
): { template: string; market: string; params: string | null } {
  const market = String(marketRaw || "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9_-]{3,24}$/.test(market))
    throw new Error(
      `Enter a valid market id, e.g. I-BTC_INR (got "${market}")`,
    );

  let params: string | null = null;
  if (template === "custom") {
    params = JSON.stringify(sanitizeCustomDef(String(rawParams ?? "")));
  } else {
    // New adds are restricted to ACTIVE/EXPERIMENTAL templates: retired ones (mean
    // reversion) keep resolving for legacy rows but can no longer be added.
    if (
      !(ACTIVE_TEMPLATES as readonly string[]).includes(template) &&
      !(EXPERIMENTAL_TEMPLATES as readonly string[]).includes(template)
    )
      throw new Error("unknown template");
    if (isShortCapable(template)) {
      // Short-capable templates: an explicit stop-loss AND take-profit are MANDATORY
      // (the UI always sends the full param set; a missing/zero value is refused here
      // regardless of what the client did). Stored explicitly even at stock values so
      // the row carries its own exits.
      let parsed: Record<string, unknown> = {};
      if (rawParams) {
        try {
          parsed = JSON.parse(String(rawParams)) as Record<string, unknown>;
        } catch {
          throw new Error("Invalid strategy parameters.");
        }
      }
      const sl = Number(parsed?.stop_loss_pct);
      const tp = Number(parsed?.take_profit_pct);
      if (!Number.isFinite(sl) || sl < 0.005 || sl > 0.2)
        throw new Error(
          "Short-capable strategies require an explicit stop-loss between 0.5% and 20%.",
        );
      if (!Number.isFinite(tp) || tp < 0.01 || tp > 0.5)
        throw new Error(
          "Short-capable strategies require an explicit take-profit between 1% and 50%.",
        );
      const clean =
        sanitizeParams(template as PickableTemplate, parsed) ?? {};
      params = JSON.stringify({
        ...clean,
        stop_loss_pct: Number(sl.toFixed(6)),
        take_profit_pct: Number(tp.toFixed(6)),
      });
    } else if (rawParams) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(rawParams));
      } catch {
        throw new Error("Invalid strategy parameters.");
      }
      const clean = sanitizeParams(template as PickableTemplate, parsed);
      params = clean ? JSON.stringify(clean) : null;
    }
  }
  return { template, market, params };
}

/** Add one template across several coins, or several distinct template+market pairs,
 *  in a single call. Backs both the multi-coin add form and the "compare the
 *  strategies" cross-coin comparison, which each add several rows at once. */
const MAX_TOTAL_STRATEGIES = 50;
const MAX_HF_STRATEGIES = 2;

export async function addStrategiesAction(
  items: { template: string; market: string; params?: string | null }[],
) {
  const userId = await requireUserId();
  if (!Array.isArray(items) || items.length === 0)
    throw new Error("Select at least one coin.");
  if (items.length > 60) throw new Error("Too many strategies at once.");
  // Short-capable templates need the explicit Settings opt-in - a SEPARATE consent
  // from everything else, checked server-side so a crafted request can't skip it.
  if (items.some((it) => isShortCapable(String(it.template)))) {
    const allowed = await q.getAllowShorting(userId);
    if (!allowed)
      throw new Error(
        'Enable "Allow short-capable strategies" in Settings before adding this template.',
      );
  }
  const [{ exchange }, existing, tier] = await Promise.all([
    q.credentialsLinked(userId),
    q.listStrategies(userId),
    q.effectiveTier(userId),
  ]);
  if (isPricingEnforced() && !isProTier(tier.name)) {
    const disallowed = items.find(
      (it) => !isFreeStarterTemplate(String(it.template)),
    );
    if (disallowed) {
      throw new Error(
        "Free accounts include Bollinger Breakout and Donchian Trend. Upgrade to Pro for all 6 templates + AI Forecast and Custom Builder.",
      );
    }
    const enabledCount = existing.filter((s) => s.enabled).length;
    if (enabledCount + items.length > FREE_MAX_ACTIVE) {
      throw new Error(
        `Free accounts can run ${FREE_MAX_ACTIVE} active strategy at a time. Upgrade to Pro or remove your existing strategy first.`,
      );
    }
  }
  if (existing.length + items.length > MAX_TOTAL_STRATEGIES) {
    throw new Error(
      `You can keep up to ${MAX_TOTAL_STRATEGIES} strategies per account. Remove unused strategies first.`,
    );
  }
  const hfCount =
    existing.filter((r) => r.template === "hf_forecast").length +
    items.filter((it) => String(it.template) === "hf_forecast").length;
  if (hfCount > MAX_HF_STRATEGIES) {
    throw new Error(
      `You can run up to ${MAX_HF_STRATEGIES} Chronos forecast strategies at once.`,
    );
  }
  const prepared = items.map((it) =>
    prepareStrategyInsert(
      String(it.template),
      marketFor(exchange, String(it.market || "").trim().toUpperCase()),
      it.params ?? null,
    ),
  );
  await q.addStrategiesBatch(userId, prepared);
  revalidatePath("/strategies");
}

export async function toggleStrategyAction(id: string, enabled: boolean) {
  const userId = await requireUserId();
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error("Invalid strategy id.");
  }
  if (Boolean(enabled) && isPricingEnforced()) {
    const [tier, rows] = await Promise.all([
      q.effectiveTier(userId),
      q.listStrategies(userId),
    ]);
    if (!isProTier(tier.name)) {
      const target = rows.find((r) => r.id === id);
      if (target && !isFreeStarterTemplate(target.template)) {
        throw new Error(
          "This strategy template requires Strattice Pro. Upgrade on Billing to re-enable it.",
        );
      }
      const otherEnabled = rows.filter((r) => r.enabled && r.id !== id).length;
      if (otherEnabled >= FREE_MAX_ACTIVE) {
        throw new Error(
          `Free accounts can run ${FREE_MAX_ACTIVE} active strategy at a time. Turn off your other strategy or upgrade to Pro.`,
        );
      }
    }
  }
  await q.setStrategyEnabled(userId, id, Boolean(enabled));
  revalidatePath("/strategies");
}

export async function removeStrategyAction(id: string) {
  const userId = await requireUserId();
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error("Invalid strategy id.");
  }
  const [strategies, positions] = await Promise.all([
    q.listStrategies(userId),
    q.openPositions(userId),
  ]);
  const target = strategies.find((s) => s.id === id);
  if (target) {
    const blockingPos = positions.some(
      (p: any) =>
        p.market === target.market &&
        (p.strategy === target.template ||
          String(p.strategy || "").startsWith(`${target.template}_`)),
    );
    if (blockingPos) {
      throw new Error(
        "This strategy currently holds an open position. Disable it instead so its stop-loss stays managed until it closes.",
      );
    }
  }
  await q.removeStrategy(userId, id);
  revalidatePath("/strategies");
}

export async function setStrategyWeightsAction(
  weights: Record<string, number>,
) {
  const userId = await requireUserId();
  if (!weights || typeof weights !== "object" || Array.isArray(weights)) {
    throw new Error("Invalid weights payload");
  }
  const entries = Object.entries(weights);
  if (entries.length === 0 || entries.length > 60) {
    throw new Error("Too many strategy weights in one request");
  }
  const clean: Record<string, number> = {};
  for (const [id, w] of entries) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error("Invalid strategy id");
    }
    if (typeof w !== "number" || !Number.isFinite(w) || w < 0.01 || w > 1000) {
      throw new Error("Weights must be finite numbers between 0.01 and 1000");
    }
    clean[id] = w;
  }
  await q.setStrategyWeights(userId, clean);
  revalidatePath("/strategies");
}

// The supervisor turns bot_state.live into the engine's DRY_RUN=false +
// LIVE_TRADING_CONFIRM pair, so this flag alone arms real-money trading. Enabling it
// therefore goes through goLiveAction (typed confirmation + preconditions); this action
// only turns things ON with linked keys, and always allows turning things OFF -
// the off direction is a safety control and must never be gated.
export async function setBotAction(patch: {
  active?: boolean;
  live?: boolean;
}) {
  const userId = await requireUserId();
  if (!patch || typeof patch !== "object") {
    throw new Error("Invalid bot state patch.");
  }
  if (patch.live !== undefined && typeof patch.live !== "boolean") {
    throw new Error("Invalid live flag.");
  }
  if (patch.active !== undefined && typeof patch.active !== "boolean") {
    throw new Error("Invalid active flag.");
  }
  if (patch.live)
    throw new Error("Enabling live trading requires confirmation.");
  await q.setBotState(userId, {
    ...(patch.active !== undefined ? { active: patch.active } : {}),
    ...(patch.live !== undefined ? { live: false } : {}),
  });
  revalidatePath("/account");
  revalidatePath("/dashboard");
}

/** The only path that arms real-money trading. Mirrors the bot's own double-lock
 *  (DRY_RUN=false + LIVE_TRADING_CONFIRM): keys must be linked, at least one strategy
 *  enabled, and the user must have typed the confirmation phrase. */
export async function goLiveAction(confirmPhrase: string) {
  const userId = await requireUserId();
  if (
    typeof confirmPhrase !== "string" ||
    confirmPhrase.trim().toUpperCase() !== GO_LIVE_PHRASE
  )
    throw new Error(`Type "${GO_LIVE_PHRASE}" to confirm.`);
  const [creds, strategies, tier] = await Promise.all([
    q.credentialsLinked(userId),
    q.listStrategies(userId),
    q.effectiveTier(userId),
  ]);
  if (isPricingEnforced() && !isProTier(tier.name)) {
    throw new Error(
      "Real Money trading requires Strattice Pro (₹199/mo). Upgrade on Billing to go live.",
    );
  }
  if (!creds.linked)
    throw new Error("Link your exchange API keys before going live.");
  if (!strategies.some((s) => s.enabled))
    throw new Error("Enable at least one strategy before going live.");
  await q.setBotState(userId, { live: true });
  revalidatePath("/account");
  revalidatePath("/dashboard");
}

// ---------- notification preferences ----------
export async function getNotificationPrefsAction() {
  const userId = await requireUserId();
  const p = await q.getNotificationPrefs(userId);
  return {
    emailEnabled: !!p.email_enabled,
    telegramEnabled: !!p.telegram_enabled,
    telegramChatId: p.telegram_chat_id ?? "",
    telegramConfigured: telegramConfigured(),
  };
}

export async function setEmailNotificationsAction(enabled: boolean) {
  const userId = await requireUserId();
  await q.setNotificationPrefs(userId, { emailEnabled: enabled });
  revalidatePath("/settings");
}

/** Save (and enable) a Telegram chat id. Sends a confirmation message so the user gets
 *  immediate proof the id + bot chat are wired up; a failed send is reported, not fatal. */
export async function saveTelegramNotificationsAction(
  chatId: string,
): Promise<{ ok: true; test: "sent" | "failed" | "unconfigured" }> {
  const userId = await requireUserId();
  const tgLim = await rateLimitStore.consume(`tg:${userId}`, {
    window: 3600,
    max: 5,
  });
  if (!tgLim.allowed) {
    throw new Error("Too many Telegram test requests. Wait a little before retrying.");
  }
  const id = typeof chatId === "string" ? chatId.trim() : "";
  if (!/^\d{5,20}$/.test(id)) {
    throw new Error(
      "Enter your personal numeric chat id from @userinfobot (positive digits only).",
    );
  }
  await q.setNotificationPrefs(userId, {
    telegramEnabled: true,
    telegramChatId: id,
  });
  const res = await sendTelegram(
    id,
    bullets("Strattice connected", [
      ["Alerts", "on"],
      ["You'll get", "buy / sell fills"],
    ]),
  );
  const test = res.ok
    ? "sent"
    : res.reason === "unconfigured"
      ? "unconfigured"
      : "failed";
  revalidatePath("/settings");
  return { ok: true, test };
}

export async function removeTelegramNotificationsAction() {
  const userId = await requireUserId();
  await q.setNotificationPrefs(userId, {
    telegramEnabled: false,
    telegramChatId: null,
  });
  revalidatePath("/settings");
}

export async function setCurrencyAction(currency: string) {
  const userId = await requireUserId();
  if (!isCurrencyCode(currency)) throw new Error("Unknown currency.");
  await q.setCurrency(userId, currency);
  revalidatePath("/settings");
}

/** Explicit opt-in/out for short-capable strategy templates. Turning it OFF is always
 *  allowed (it's a safety control); it does not remove already-added strategies, but the
 *  add path refuses new short-capable rows while the permission is off. */
export async function setAllowShortingAction(allowed: boolean) {
  const userId = await requireUserId();
  await q.setAllowShorting(userId, !!allowed);
  revalidatePath("/settings");
  revalidatePath("/strategies");
}

export async function setBtcFilterEnabledAction(enabled: boolean) {
  const userId = await requireUserId();
  await q.setBtcFilterEnabled(userId, !!enabled);
  revalidatePath("/settings");
  revalidatePath("/dashboard");
}

export async function rotateWebhookTokenAction(): Promise<{
  token: string;
  enabled: boolean;
  lastUsedAt: number | null;
}> {
  const userId = await requireUserId();
  const res = await rotateWebhookToken(userId);
  revalidatePath("/settings");
  return res;
}

export async function toggleWebhookEnabledAction(enabled: boolean) {
  const userId = await requireUserId();
  await setWebhookEnabled(userId, !!enabled);
  revalidatePath("/settings");
}

export async function setStatWindowAction(statWindow: string) {
  const userId = await requireUserId();
  if (!isStatWindow(statWindow)) throw new Error("Unknown timeline.");
  await q.setStatWindow(userId, statWindow);
  revalidatePath("/settings");
  revalidatePath("/dashboard");
}

// ---------- billing (Cashfree hybrid + Coupons & Referrals) ----------
async function getRawClientIp(): Promise<string | null> {
  try {
    const h = await headers();
    const vff = h.get("x-vercel-forwarded-for");
    if (vff) return vff.split(",")[0].trim();
    const cf = h.get("cf-connecting-ip");
    if (cf) return cf.trim();
    const realIp = h.get("x-real-ip");
    if (realIp) return realIp.trim();
    const xff = h.get("x-forwarded-for");
    if (xff) return xff.split(",")[0].trim();
  } catch {
    // headers() can throw in non-request contexts during tests.
  }
  return null;
}

export async function previewPromoCodeAction(
  planId: ProPlanId,
  rawCode: string,
): Promise<PromoPreviewResult> {
  if (!isCheckoutEnabled()) {
    return {
      ok: false,
      error: "Checkout is not open yet. Everything is free during December preview.",
    };
  }
  const user = await getUser();
  if (!user) return { ok: false, error: "Sign in to apply a code." };
  if (typeof planId !== "string" || !isProPlanId(planId)) {
    return { ok: false, error: "Select a valid Pro plan." };
  }
  const lim = await rateLimitStore.consume(`promo:${user.id}`, {
    window: 600,
    max: 30,
  });
  if (!lim.allowed) {
    return {
      ok: false,
      error: `Too many code checks. Wait ${lim.retryAfter ?? 60}s and try again.`,
    };
  }
  return evaluatePromoForUser({
    userId: user.id,
    userEmail: user.email,
    planId,
    rawCode: String(rawCode ?? ""),
  });
}

export async function startProCheckoutAction(
  planId: ProPlanId,
  phone: string,
  promoCode?: string,
): Promise<
  | {
      kind: "subscription" | "order";
      sessionId: string;
      mode: typeof cashfreeMode;
    }
  | {
      kind: "comped";
      orderId: string;
      validUntilUnix: number;
      totalDays: number;
    }
> {
  if (!isCheckoutEnabled()) {
    throw new Error(
      "Paid Pro checkout opens on 1 January 2027. Everything is free during December early access.",
    );
  }
  const user = await getUser();
  if (!user) throw new Error("unauthorized");
  const checkoutLimit = await rateLimitStore.consume(`checkout:${user.id}`, {
    window: 600,
    max: 10,
  });
  if (!checkoutLimit.allowed) {
    throw new Error(
      `Too many checkout attempts. Wait ${checkoutLimit.retryAfter ?? 60}s and try again.`,
    );
  }
  if (typeof planId !== "string" || !isProPlanId(planId)) {
    throw new Error("Select a valid Pro plan.");
  }

  const trimmedCode = String(promoCode ?? "").trim();
  let promoPreview: (PromoPreviewResult & { ok: true }) | null = null;
  if (trimmedCode) {
    const lim = await rateLimitStore.consume(`promo:${user.id}`, {
      window: 600,
      max: 30,
    });
    if (!lim.allowed) {
      throw new Error(
        `Too many code checks. Wait ${lim.retryAfter ?? 60}s and try again.`,
      );
    }
    const evaluated = await evaluatePromoForUser({
      userId: user.id,
      userEmail: user.email,
      planId,
      rawCode: trimmedCode,
    });
    if (!evaluated.ok) {
      throw new Error(evaluated.error);
    }
    promoPreview = evaluated;

    // 100%-off comped coupons activate directly without Cashfree.
    if (promoPreview.kind === "coupon" && promoPreview.isFreeComp) {
      const comped = await redeemCompedCouponOrder({
        userId: user.id,
        userEmail: user.email,
        planId,
        rawCode: trimmedCode,
      });
      revalidatePath("/billing");
      revalidatePath("/dashboard");
      revalidatePath("/strategies");
      revalidatePath("/account");
      return {
        kind: "comped",
        orderId: comped.orderId,
        validUntilUnix: comped.validUntilUnix,
        totalDays: comped.totalDays,
      };
    }
  }

  const cleanPhone = String(phone || "").trim();
  if (!/^\d{10}$/.test(cleanPhone)) {
    throw new Error("Enter a valid 10-digit Indian mobile number.");
  }

  const plan = PRO_PLANS[planId];
  const base = (process.env.BETTER_AUTH_URL || "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
  const customer = {
    name: user.name || user.email,
    email: user.email,
    phone: cleanPhone,
  };

  // Discounted or bonus-day checkouts always route through PG Orders so Cashfree
  // charges the exact server-computed final amount.
  if (
    !promoPreview &&
    (plan.billingType === "subscription" ||
      (plan.id === "pro_monthly" &&
        process.env.CASHFREE_SUBSCRIPTIONS_ENABLED === "true"))
  ) {
    const subscriptionId = `sub_${Date.now()}_${randomUUID().slice(0, 8)}`;
    await q.createPendingSubscription(user.id, subscriptionId, "pro");
    const res = await createSubscription({
      subscriptionId,
      userId: user.id,
      tier: "pro",
      customer,
      returnUrl: `${base}/billing?sub=${subscriptionId}`,
    });
    return {
      kind: "subscription",
      sessionId: res.subscription_session_id,
      mode: cashfreeMode,
    };
  }

  const orderId = `ord_${Date.now()}_${randomUUID().slice(0, 8)}`;
  let chargeAmount = plan.priceInr;
  if (promoPreview) {
    const rawIp = await getRawClientIp();
    const reserved = await reservePromoForOrder({
      orderId,
      userId: user.id,
      userEmail: user.email,
      planId,
      rawCode: trimmedCode,
      rawIp,
    });
    chargeAmount = reserved.finalAmountInr;
  } else {
    await q.createPendingSubscription(user.id, orderId, plan.id, {
      baseAmountInr: plan.priceInr,
      discountInr: 0,
      expectedAmountInr: plan.priceInr,
      bonusDays: 0,
    });
  }

  try {
    const res = await createPrepaidOrder({
      orderId,
      userId: user.id,
      planId: plan.id,
      amountInr: chargeAmount,
      customer,
      returnUrl: `${base}/billing?order=${orderId}`,
    });
    return {
      kind: "order",
      sessionId: res.payment_session_id,
      mode: cashfreeMode,
    };
  } catch (e) {
    await q.markCheckoutStatus(orderId, "failed").catch(() => {});
    if (promoPreview) {
      await releasePromoOnWebhookFailure(orderId).catch(() => {});
    }
    throw e;
  }
}

export async function startSubscriptionAction(tier: string, phone: string) {
  if (!isCheckoutEnabled())
    throw new Error(
      "Paid Pro checkout opens on 1 January 2027. Everything is free during December early access.",
    );
  if (!PAID_TIERS.includes(tier as TierName)) throw new Error("invalid tier");
  return startProCheckoutAction("pro_monthly", phone);
}

export async function cancelSubscriptionAction() {
  const userId = await requireUserId();
  const sub = await q.getSubscription(userId);
  if (!sub?.cashfree_sub_id) throw new Error("no active subscription");
  await cancelSubscription(sub.cashfree_sub_id);
  // keep access until period_end (grace); webhook will also confirm.
  await q.setSubscriptionStatus(sub.cashfree_sub_id, "cancelled");
  revalidatePath("/billing");
}

// ---------- admin (owner-only) ----------
export async function adminInspectUserAction(
  userId: string,
): Promise<q.AdminUserDetail | null> {
  await requireAdmin();
  if (
    typeof userId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(userId.trim())
  ) {
    throw new Error("invalid user");
  }
  return q.getAdminUserDetail(userId.trim());
}

export async function adminSetTierAction(userId: string, tier: string) {
  const admin = await requireAdmin();
  if (
    typeof userId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(userId.trim())
  ) {
    throw new Error("invalid user");
  }
  const compPlanMap: Record<string, { dbTier: string; days: number }> = {
    free: { dbTier: "free", days: 0 },
    pro: { dbTier: "pro", days: 30 },
    pro_6m: { dbTier: "pro", days: 180 },
    pro_yearly: { dbTier: "pro", days: 365 },
  };
  let target = compPlanMap[tier];
  if (!target && Object.hasOwn(TIERS, tier)) {
    target = { dbTier: tier, days: tier === "free" ? 0 : 30 };
  }
  if (!target) throw new Error("invalid tier");
  const cleanId = userId.trim();
  const existing = await q.getSubscription(cleanId);
  if (
    existing?.cashfree_sub_id &&
    (existing.status === "active" || existing.status === "past_due")
  ) {
    await cancelSubscription(existing.cashfree_sub_id);
  }
  await q.adminSetTier(cleanId, target.dbTier, target.days);
  await logAdminAudit(admin.email, "admin_set_tier", cleanId, {
    tier: target.dbTier,
    days: target.days,
  });
  revalidatePath("/admin");
}

export async function adminDisableBotAction(userId: string) {
  const admin = await requireAdmin();
  if (
    typeof userId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(userId.trim())
  ) {
    throw new Error("invalid user");
  }
  const cleanId = userId.trim();
  await q.adminDisableBot(cleanId);
  await logAdminAudit(admin.email, "admin_disable_bot", cleanId);
  revalidatePath("/admin");
}

export async function adminGrantFoundingProAction(): Promise<{
  granted: number;
  totalUsers: number;
}> {
  const admin = await requireAdmin();
  const res = await q.grantFoundingProToExistingUsers(FOUNDING_PRO_UNTIL_UNIX);
  await logAdminAudit(admin.email, "admin_grant_founding_pro", null, res);
  revalidatePath("/admin");
  revalidatePath("/billing");
  revalidatePath("/strategies");
  revalidatePath("/account");
  return res;
}

// ---------- supervisor control (owner-only) ----------
// Start/stop/restart the shared supervisor process from the admin console. Because the app
// only reaches the supervisor through D1, "stop" means pause (stop every engine but keep the
// loop polling so "start" can resume it) rather than kill the OS process. All three take
// effect on the supervisor's next poll.
export async function adminStartSupervisorAction() {
  const admin = await requireAdmin();
  await q.setSupervisorDesiredState("running");
  await logAdminAudit(admin.email, "supervisor_start");
  revalidatePath("/admin");
}

export async function adminStopSupervisorAction() {
  const admin = await requireAdmin();
  await q.setSupervisorDesiredState("paused");
  await logAdminAudit(admin.email, "supervisor_stop");
  revalidatePath("/admin");
}

export async function adminRestartSupervisorAction() {
  const admin = await requireAdmin();
  await q.requestSupervisorRestart();
  await logAdminAudit(admin.email, "supervisor_restart");
  revalidatePath("/admin");
}

/** One-click onboarding helper: ensures at least one starter strategy is enabled
 *  (adding Bollinger Breakout on BTC if none exist) and turns the bot ON in safe
 *  Practice Mode (live=false). Works even before exchange keys are linked. */
export async function quickStartPracticeAction(): Promise<{
  addedStarter: boolean;
  exchangeLabel: string;
}> {
  const userId = await requireUserId();
  const [creds, strategies] = await Promise.all([
    q.credentialsLinked(userId),
    q.listStrategies(userId),
  ]);

  let addedStarter = false;
  if (strategies.filter((s) => s.enabled).length === 0) {
    const existing = strategies.find((s) => s.template === "bb_breakout");
    if (existing) {
      await q.setStrategyEnabled(userId, existing.id, true);
    } else {
      const prepared = prepareStrategyInsert(
        "bb_breakout",
        marketFor(creds.exchange, "I-BTC_INR"),
        null,
      );
      await q.addStrategy(userId, prepared.template, prepared.market, prepared.params);
      addedStarter = true;
    }
  }

  await q.setBotState(userId, { active: true, live: false });
  revalidatePath("/account");
  revalidatePath("/strategies");
  revalidatePath("/dashboard");
  return {
    addedStarter,
    exchangeLabel: creds.linked
      ? EXCHANGE_META[creds.exchange].label
      : "Practice Mode",
  };
}

// ---------- admin email service (owner-only) ----------
const VALID_SEGMENTS = new Set([
  "",
  "verified",
  "linked",
  "no_keys",
  "bot_active",
  "bot_live",
  "bot_practice",
  "linked_bot_off",
  "suppressed",
]);

function sanitizeEmailFilter(raw: unknown): AdminEmailFilter {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const segment = VALID_SEGMENTS.has(String(f.segment ?? ""))
    ? (String(f.segment ?? "") as AdminEmailFilter["segment"])
    : "";
  const exchange =
    f.exchange === "coindcx" || f.exchange === "binance" ? f.exchange : "";
  const tierRaw = String(f.tier ?? "");
  const tier = Object.hasOwn(TIERS, tierRaw)
    ? (tierRaw as AdminEmailFilter["tier"])
    : "";
  const qStr = String(f.q ?? "").trim().slice(0, 100);
  const excludedUserIds = Array.isArray(f.excludedUserIds)
    ? f.excludedUserIds
        .map((id) => String(id).trim())
        .filter((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id))
        .slice(0, 200)
    : [];
  return { segment, exchange, tier, q: qStr, excludedUserIds };
}

export async function adminGetEmailOverviewAction(): Promise<{
  status: RedactedEmailOverview;
  logs: q.AdminEmailLogRow[];
}> {
  await requireAdmin();
  const [status, logs] = await Promise.all([
    getRedactedEmailOverview(),
    q.listAdminEmailLogs(15),
  ]);
  return { status, logs };
}

export async function adminSaveEmailSettingsAction(input: {
  provider: EmailProvider;
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPassword?: string;
  smtpFrom?: string;
  smtpFromName?: string;
  resendApiKey?: string;
  webhookUrl?: string;
}): Promise<RedactedEmailOverview> {
  const admin = await requireAdmin();
  const provider: EmailProvider =
    input.provider === "resend" || input.provider === "webhook"
      ? input.provider
      : "smtp";

  const existing = await q.getEmailSettingsRow();

  const smtpHost =
    sanitizeEmailHeader(String(input.smtpHost || "smtp.gmail.com")).slice(
      0,
      120,
    ) || "smtp.gmail.com";
  if (isDisallowedHost(smtpHost)) {
    throw new Error("SMTP host cannot target local or private network hosts.");
  }
  const parsedPort = Number(input.smtpPort || 587);
  const smtpPort =
    Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535
      ? parsedPort
      : 587;
  const smtpUser = sanitizeEmailHeader(String(input.smtpUser || "")).slice(
    0,
    254,
  );
  if (smtpUser && !isValidEmailAddress(smtpUser)) {
    throw new Error("Enter a valid SMTP username email address.");
  }
  const smtpFromRaw = sanitizeEmailHeader(
    String(input.smtpFrom || smtpUser || ""),
  ).slice(0, 254);
  if (smtpFromRaw && !isValidEmailAddress(smtpFromRaw)) {
    throw new Error("Enter a valid Sender (From) email address.");
  }
  const smtpFromName =
    sanitizeEmailHeader(String(input.smtpFromName || "Strattice")).slice(
      0,
      64,
    ) || "Strattice";

  const rawPass =
    typeof input.smtpPassword === "string" ? input.smtpPassword.trim() : "";
  const smtpPassEnc = rawPass
    ? await encrypt(rawPass.slice(0, 256))
    : existing?.smtp_pass_enc ?? null;

  const rawResend =
    typeof input.resendApiKey === "string" ? input.resendApiKey.trim() : "";
  const resendApiKeyEnc = rawResend
    ? await encrypt(rawResend.slice(0, 256))
    : existing?.resend_api_key_enc ?? null;

  const rawWebhook =
    typeof input.webhookUrl === "string" ? input.webhookUrl.trim() : "";
  let webhookUrlEnc = existing?.webhook_url_enc ?? null;
  if (rawWebhook) {
    const safeUrl = validateWebhookUrl(rawWebhook);
    webhookUrlEnc = await encrypt(safeUrl);
  }

  await q.saveEmailSettingsRow({
    provider,
    smtpHost,
    smtpPort,
    smtpUser: smtpUser || null,
    smtpPassEnc,
    smtpFrom: smtpFromRaw || null,
    smtpFromName,
    resendApiKeyEnc,
    webhookUrlEnc,
    updatedBy: admin.email,
  });

  revalidatePath("/admin");
  return getRedactedEmailOverview();
}

export async function adminResetEmailSettingsAction(): Promise<RedactedEmailOverview> {
  await requireAdmin();
  await q.resetEmailSettingsRow();
  revalidatePath("/admin");
  return getRedactedEmailOverview();
}

export async function adminSendTestEmailAction(draft?: unknown): Promise<{
  ok: boolean;
  recipient: string;
  provider: EmailProvider;
  error?: string;
}> {
  const admin = await requireAdmin();
  const testLim = await rateLimitStore.consume(`admin-email-test:${admin.id}`, {
    window: 600,
    max: 10,
  });
  if (!testLim.allowed) {
    throw new Error("Too many test emails. Wait a few minutes before retrying.");
  }
  const content =
    draft && typeof draft === "object"
      ? validateAdminEmailContent(draft)
      : undefined;
  const res = await sendAdminTestEmail(admin.email, admin.name, content);
  return { ...res, recipient: admin.email };
}

export async function adminPreviewMassEmailAction(filterRaw: unknown): Promise<{
  total: number;
  recipients: q.AdminEmailRecipient[];
}> {
  await requireAdmin();
  const filter = sanitizeEmailFilter(filterRaw);
  return q.queryAdminEmailRecipients(filter, 100);
}

export async function adminSendMassEmailAction(
  filterRaw: unknown,
  contentRaw: unknown,
): Promise<{
  matched: number;
  delivered: number;
  failed: number;
  provider: EmailProvider;
  errors: string[];
}> {
  const admin = await requireAdmin();
  const massLim = await rateLimitStore.consume(`admin-mass-email:${admin.id}`, {
    window: 600,
    max: 5,
  });
  if (!massLim.allowed) {
    throw new Error(
      "Too many broadcast sends in 10 minutes. Wait a few minutes before sending another.",
    );
  }
  const filter = sanitizeEmailFilter(filterRaw);
  const content = validateAdminEmailContent(contentRaw);
  const { total, recipients } = await q.queryAdminEmailRecipients(filter, 500);
  if (recipients.length === 0) {
    return {
      matched: 0,
      delivered: 0,
      failed: 0,
      provider: (await getRedactedEmailOverview()).provider,
      errors: ["No matching recipients for these filters."],
    };
  }
  const res = await sendAdminEmailBatch(
    recipients.map((r) => ({ email: r.email, name: r.name })),
    content,
  );
  await q.logAdminEmailSend({
    kind: content.kind,
    subject: content.subject,
    recipientCount: recipients.length,
    deliveredCount: res.delivered,
    failedCount: res.failed,
    provider: res.provider,
    sentBy: admin.email,
  });
  await logAdminAudit(admin.email, "admin_mass_email", null, {
    kind: content.kind,
    matched: total,
    delivered: res.delivered,
  });
  revalidatePath("/admin");
  return {
    matched: total,
    delivered: res.delivered,
    failed: res.failed,
    provider: res.provider,
    errors: res.errors,
  };
}

export async function adminSetUserEmailSuppressionAction(
  userId: string,
  suppressed: boolean,
  reason?: string,
) {
  const admin = await requireAdmin();
  if (
    typeof userId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(userId.trim())
  ) {
    throw new Error("Invalid user id.");
  }
  const cleanReason =
    typeof reason === "string"
      ? sanitizeEmailHeader(reason).slice(0, 160) || null
      : null;
  await q.setUserEmailSuppression(
    userId.trim(),
    Boolean(suppressed),
    cleanReason,
    admin.email,
  );
  revalidatePath("/admin");
}

export async function adminSendDirectEmailAction(
  userId: string,
  contentRaw: unknown,
): Promise<{
  ok: boolean;
  email: string;
  provider: EmailProvider;
  error?: string;
}> {
  const admin = await requireAdmin();
  const dirLim = await rateLimitStore.consume(`admin-direct-email:${admin.id}`, {
    window: 600,
    max: 20,
  });
  if (!dirLim.allowed) {
    throw new Error("Too many direct emails sent recently. Please pause briefly.");
  }
  if (
    typeof userId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(userId.trim())
  ) {
    throw new Error("Invalid user id.");
  }
  const contact = await q.getUserContact(userId.trim());
  if (!contact?.email) {
    throw new Error("User account not found.");
  }
  const content = validateAdminEmailContent(contentRaw);
  const res = await sendAdminEmailBatch(
    [{ email: contact.email, name: contact.name }],
    content,
  );
  await q.logAdminEmailSend({
    kind: `direct:${content.kind}`,
    subject: content.subject,
    recipientCount: 1,
    deliveredCount: res.delivered,
    failedCount: res.failed,
    provider: res.provider,
    sentBy: admin.email,
  });
  revalidatePath("/admin");
  return {
    ok: res.delivered === 1 && res.failed === 0,
    email: contact.email,
    provider: res.provider,
    error: res.errors[0],
  };
}

export async function adminSendWeeklyDigestNowAction(): Promise<{
  ok: boolean;
  to: string;
  newUsers7d: number;
  newPaying7d: number;
  provider: EmailProvider;
  error?: string;
}> {
  const admin = await requireAdmin();
  const digest = await q.getWeeklyFounderDigest();
  const res = await sendWeeklyFounderDigestEmail(admin.email, digest);
  const subject = `Strattice Weekly Digest (${digest.windowLabel}): +${digest.newUsers7d} users, +${digest.newPaying7d} paying`;
  await q.logAdminEmailSend({
    kind: "digest:weekly",
    subject,
    recipientCount: 1,
    deliveredCount: res.ok ? 1 : 0,
    failedCount: res.ok ? 0 : 1,
    provider: res.provider,
    sentBy: admin.email,
  });
  revalidatePath("/admin");
  return {
    ok: res.ok,
    to: admin.email,
    newUsers7d: digest.newUsers7d,
    newPaying7d: digest.newPaying7d,
    provider: res.provider,
    error: res.error,
  };
}

// ---------- admin coupon & referral management (owner-only) ----------

export interface AdminCouponFormInput {
  code: string;
  campaignTag?: string;
  note?: string;
  discountType: DiscountType;
  discountValue: number;
  maxDiscountInr?: number | null;
  applicablePlans?: ProPlanId[] | null;
  minOrderInr?: number;
  firstTimeOnly?: boolean;
  allowedEmailDomain?: string;
  maxRedemptions?: number | null;
  maxPerUser?: number;
  startsAtIso?: string | null;
  expiresAtIso?: string | null;
  active?: boolean;
}

function parseIsoSeconds(raw?: string | null): number | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw new Error("Enter a valid date and time.");
  return Math.floor(ms / 1000);
}

export async function adminCreateCouponAction(
  input: AdminCouponFormInput,
): Promise<CouponRow> {
  const admin = await requireAdmin();
  const plans =
    input.applicablePlans && input.applicablePlans.length > 0
      ? input.applicablePlans.filter((p): p is ProPlanId => isProPlanId(p))
      : null;
  const row = await createCouponAdmin({
    code: input.code,
    campaignTag: input.campaignTag,
    note: input.note,
    discountType: input.discountType,
    discountValue: Number(input.discountValue),
    maxDiscountInr:
      input.maxDiscountInr != null ? Number(input.maxDiscountInr) : null,
    applicablePlans: plans,
    minOrderInr: Number(input.minOrderInr ?? 0),
    firstTimeOnly: !!input.firstTimeOnly,
    allowedEmailDomain: input.allowedEmailDomain,
    maxRedemptions:
      input.maxRedemptions != null ? Number(input.maxRedemptions) : null,
    maxPerUser: Number(input.maxPerUser ?? 1),
    startsAt: parseIsoSeconds(input.startsAtIso),
    expiresAt: parseIsoSeconds(input.expiresAtIso),
    active: input.active !== false,
    createdBy: admin.email,
  });
  revalidatePath("/admin");
  revalidatePath("/billing");
  return row;
}

export async function adminCreateCouponBatchAction(
  input: Omit<AdminCouponFormInput, "code"> & { prefix: string; count: number },
): Promise<CouponRow[]> {
  const admin = await requireAdmin();
  const plans =
    input.applicablePlans && input.applicablePlans.length > 0
      ? input.applicablePlans.filter((p): p is ProPlanId => isProPlanId(p))
      : null;
  const rows = await createCouponBatchAdmin({
    prefix: input.prefix,
    count: Number(input.count),
    campaignTag: input.campaignTag,
    note: input.note,
    discountType: input.discountType,
    discountValue: Number(input.discountValue),
    maxDiscountInr:
      input.maxDiscountInr != null ? Number(input.maxDiscountInr) : null,
    applicablePlans: plans,
    minOrderInr: Number(input.minOrderInr ?? 0),
    firstTimeOnly: !!input.firstTimeOnly,
    allowedEmailDomain: input.allowedEmailDomain,
    maxRedemptions:
      input.maxRedemptions != null ? Number(input.maxRedemptions) : 1,
    maxPerUser: Number(input.maxPerUser ?? 1),
    startsAt: parseIsoSeconds(input.startsAtIso),
    expiresAt: parseIsoSeconds(input.expiresAtIso),
    active: input.active !== false,
    createdBy: admin.email,
  });
  revalidatePath("/admin");
  revalidatePath("/billing");
  return rows;
}

export async function adminToggleCouponAction(
  couponId: string,
  active: boolean,
): Promise<void> {
  const admin = await requireAdmin();
  await toggleCouponActiveAdmin(couponId, !!active);
  await logAdminAudit(admin.email, "admin_toggle_coupon", null, {
    couponId,
    active: !!active,
  });
  revalidatePath("/admin");
  revalidatePath("/billing");
}

export async function adminUpdateCouponAction(args: {
  couponId: string;
  note?: string | null;
  maxRedemptions?: number | null;
  maxPerUser?: number;
  expiresAtIso?: string | null;
  active?: boolean;
}): Promise<void> {
  await requireAdmin();
  await updateCouponAdmin({
    couponId: args.couponId,
    note: args.note,
    maxRedemptions: args.maxRedemptions,
    maxPerUser: args.maxPerUser,
    expiresAt:
      args.expiresAtIso === undefined
        ? undefined
        : parseIsoSeconds(args.expiresAtIso),
    active: args.active,
  });
  revalidatePath("/admin");
  revalidatePath("/billing");
}

export async function adminDeleteCouponAction(couponId: string): Promise<void> {
  await requireAdmin();
  await deleteCouponAdmin(couponId);
  revalidatePath("/admin");
  revalidatePath("/billing");
}

export async function adminGetCouponRedemptionsAction(
  couponId?: string,
): Promise<CouponRedemptionRow[]> {
  await requireAdmin();
  return listCouponRedemptionsAdmin(couponId, 50);
}

export async function adminUpdateReferralSettingsAction(
  next: ReferralSettings,
): Promise<ReferralSettings> {
  const admin = await requireAdmin();
  const saved = await updateReferralSettingsAdmin(admin.email, next);
  revalidatePath("/admin");
  revalidatePath("/billing");
  return saved;
}

export async function adminResolveReferralAction(
  referralId: string,
  decision: "approve" | "reject",
): Promise<{ ok: true; rewardedDays: number }> {
  const admin = await requireAdmin();
  const res = await resolveReferralAdmin(referralId, decision);
  await logAdminAudit(admin.email, "admin_resolve_referral", null, {
    referralId,
    decision,
    rewardedDays: res.rewardedDays,
  });
  revalidatePath("/admin");
  revalidatePath("/billing");
  return res;
}

export async function clearOpsErrorsAction(): Promise<void> {
  const admin = await requireAdmin();
  await clearOpsErrors();
  await logAdminAudit(admin.email, "clear_ops_errors");
  revalidatePath("/admin");
}

export async function dismissOpsErrorAction(id: string): Promise<void> {
  const admin = await requireAdmin();
  if (typeof id !== "string" || !id.trim()) return;
  await dismissOpsError(id.trim());
  await logAdminAudit(admin.email, "dismiss_ops_error", null, { id: id.trim() });
  revalidatePath("/admin");
}

export async function adminSendTestOpsAlertAction(): Promise<{
  ok: boolean;
  recipient: string;
  error?: string;
}> {
  const admin = await requireAdmin();
  const lim = await rateLimitStore.consume(`ops-test:${admin.id}`, {
    window: 600,
    max: 5,
  });
  if (!lim.allowed) {
    throw new Error("Too many test ops emails. Wait a few minutes before retrying.");
  }
  return sendOpsAlertEmail({
    key: "manual_test",
    status: "test",
    message: "Watchdog email alerts are wired and working.",
    details: { triggeredBy: admin.email },
  });
}
