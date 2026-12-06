// Cashfree Subscriptions (recurring) REST client + webhook verification. Raw fetch (no SDK dep).
// Docs: https://www.cashfree.com/docs/api-reference/payments/latest/subscription/overview
// Plans are created INLINE in the subscription (plan_details) - no separate plan registry.
import { resolveTier, type TierName } from "./entitlements";
export { verifyWebhook } from "./cashfree-webhook";

const MODE =
  process.env.CASHFREE_MODE === "production" ? "production" : "sandbox";
const BASE =
  MODE === "production"
    ? "https://api.cashfree.com/pg"
    : "https://sandbox.cashfree.com/pg";
const API_VERSION = process.env.CASHFREE_API_VERSION || "2025-01-01";

function headers() {
  const id = process.env.CASHFREE_APP_ID,
    secret = process.env.CASHFREE_SECRET_KEY;
  if (!id || !secret)
    throw new Error("set CASHFREE_APP_ID, CASHFREE_SECRET_KEY");
  return {
    "Content-Type": "application/json",
    "x-api-version": API_VERSION,
    "x-client-id": id,
    "x-client-secret": secret,
  };
}

async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(BASE + path, {
    method,
    headers: headers(),
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok)
    throw new Error(`cashfree ${path} ${r.status}: ${JSON.stringify(data)}`);
  return data;
}

export interface CreateSubArgs {
  subscriptionId: string;
  userId: string;
  tier: Exclude<TierName, "free">;
  customer: { name: string; email: string; phone: string };
  returnUrl: string;
}

export async function createSubscription(a: CreateSubArgs) {
  const t = resolveTier(a.tier);
  if (t.priceInr <= 0) {
    throw new Error(`Tier "${t.name}" has no configured paid price.`);
  }
  const res = await call("POST", "/subscriptions", {
    subscription_id: a.subscriptionId,
    customer_details: {
      customer_name: a.customer.name,
      customer_email: a.customer.email,
      customer_phone: a.customer.phone,
    },
    plan_details: {
      plan_name: `Strattice ${t.name}`,
      plan_type: "PERIODIC",
      plan_amount: t.priceInr,
      plan_max_amount: t.priceInr,
      plan_max_cycles: 120, // 10 years; renews monthly until cancelled
      plan_intervals: 1,
      plan_interval_type: "MONTH",
      plan_currency: "INR",
    },
    authorization_details: {
      authorization_amount: 1,
      authorization_amount_refund: true,
    },
    subscription_meta: { return_url: a.returnUrl },
    subscription_tags: { user_id: a.userId, tier: t.name },
    subscription_note: t.name,
  });
  // response carries subscription_id + subscription_session_id for the JS checkout
  return res as {
    subscription_id: string;
    subscription_session_id: string;
    subscription_status: string;
  };
}

export async function getSubscription(id: string) {
  return call("GET", `/subscriptions/${id}`);
}

export async function cancelSubscription(id: string) {
  return call("POST", `/subscriptions/${id}/manage`, { action: "CANCEL" });
}

export interface CreateOrderArgs {
  orderId: string;
  userId: string;
  planId: "pro_monthly" | "pro_6m" | "pro_yearly";
  amountInr: number;
  customer: { name: string; email: string; phone: string };
  returnUrl: string;
}

export async function createPrepaidOrder(a: CreateOrderArgs) {
  if (a.amountInr <= 0) {
    throw new Error("Order amount must be positive.");
  }
  const orderExpiryTime = new Date(Date.now() + 25 * 60 * 1000).toISOString();
  const res = await call("POST", "/orders", {
    order_id: a.orderId,
    order_amount: a.amountInr,
    order_currency: "INR",
    order_expiry_time: orderExpiryTime,
    customer_details: {
      customer_id: a.userId,
      customer_name: a.customer.name,
      customer_email: a.customer.email,
      customer_phone: a.customer.phone,
    },
    order_meta: {
      return_url: a.returnUrl,
    },
    order_tags: {
      user_id: a.userId,
      plan_id: a.planId,
    },
    order_note: `Strattice Pro (${a.planId})`,
  });
  return res as {
    order_id: string;
    payment_session_id: string;
    order_status: string;
  };
}

export const cashfreeMode = MODE;
