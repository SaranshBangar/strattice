// Verifies the Cashfree webhook signature + replay-window scheme using the real
// verifyWebhook() in lib/cashfree.ts. Run: node scripts/check-webhook.mjs
import { createHmac } from "node:crypto";

const SECRET = "test_secret_key";
process.env.CASHFREE_SECRET_KEY = SECRET;

const { verifyWebhook } = await import("../lib/cashfree-webhook.ts");

const raw = JSON.stringify({
  type: "SUBSCRIPTION_PAYMENT_SUCCESS",
  data: { subscription_details: { subscription_id: "sub_1" } },
});
const nowMs = Date.now();
const ts = String(Math.floor(nowMs / 1000));
const sig = createHmac("sha256", SECRET)
  .update(ts + raw)
  .digest("base64");

if (!verifyWebhook(raw, sig, ts, nowMs))
  throw new Error("valid signature rejected");
if (verifyWebhook(raw + " ", sig, ts, nowMs))
  throw new Error("tampered body accepted");
if (verifyWebhook(raw, sig, String(Number(ts) + 1), nowMs))
  throw new Error("wrong timestamp accepted");
if (verifyWebhook(raw, "", ts, nowMs))
  throw new Error("empty signature accepted");
if (verifyWebhook(raw, sig, "", nowMs))
  throw new Error("empty timestamp accepted");

const staleTs = String(Math.floor((nowMs - 10 * 60 * 1000) / 1000));
const staleSig = createHmac("sha256", SECRET)
  .update(staleTs + raw)
  .digest("base64");
if (verifyWebhook(raw, staleSig, staleTs, nowMs))
  throw new Error("stale replay timestamp accepted");

console.log("webhook signature scheme OK");
