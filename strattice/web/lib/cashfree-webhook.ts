import { createHmac, timingSafeEqual } from "node:crypto";

const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

/** Verify a Cashfree webhook. Signature = base64(HMAC_SHA256(timestamp + rawBody, secret)).
 *  Enforces a +-5 minute replay tolerance on x-webhook-timestamp (seconds or milliseconds). */
export function verifyWebhook(
  rawBody: string,
  signature: string,
  timestamp: string,
  nowMs = Date.now(),
): boolean {
  const secret = process.env.CASHFREE_SECRET_KEY;
  if (!secret || !signature || !timestamp || !/^\d{10,13}$/.test(timestamp)) {
    return false;
  }
  const rawNum = Number(timestamp);
  const tsMs = timestamp.length <= 10 ? rawNum * 1000 : rawNum;
  if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > WEBHOOK_TOLERANCE_MS) {
    return false;
  }
  const expected = createHmac("sha256", secret)
    .update(timestamp + rawBody)
    .digest("base64");
  const a = Buffer.from(expected),
    b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
