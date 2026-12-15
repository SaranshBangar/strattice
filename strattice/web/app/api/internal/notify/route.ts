// Trade notifications. The Python supervisor POSTs here after it records a buy/sell
// fill (trades live in D1, written by the bot - this app only reads them), so a
// trade notification needs a push from that side. Guarded by a shared secret.
//
// Fans a fill out to the channels the user has enabled: email (default on) and/or
// Telegram (opt-in with a saved chat id). The single-user bot path (email sent directly,
// no userId) has no stored prefs, so it always emails, as before.
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import * as q from "@/lib/queries";
import { trySettleReferralAfterTrade } from "@/lib/coupon-queries";
import { isValidEmailAddress, sendBillingEmail, sendTradeEmail } from "@/lib/email";
import { sendTradeTelegram } from "@/lib/telegram";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs"; // node:tls SMTP
export const dynamic = "force-dynamic";

// Constant-time shared-secret check hashed to fixed 32-byte digests so even
// key-length differences cannot leak via timing.
function keyMatches(supplied: string | null, expected: string): boolean {
  if (!supplied) return false;
  const a = createHash("sha256").update(supplied).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const key = process.env.INTERNAL_API_KEY;
  if (!key || !keyMatches(req.headers.get("x-internal-key"), key)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let b: any;
  try {
    b = await req.json();
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  const userId = String(b.userId || "").trim();
  const directEmail = String(b.email || "").trim();
  const side = String(b.side || "").toLowerCase();
  const market = String(b.market || "").trim().toUpperCase();
  if (
    (!userId && !directEmail) ||
    (userId && !/^[A-Za-z0-9_-]{1,64}$/.test(userId)) ||
    (side !== "buy" && side !== "sell") ||
    !/^[A-Z0-9_-]{3,24}$/.test(market)
  ) {
    return NextResponse.json(
      { error: "need valid userId or email, side (buy|sell), market" },
      { status: 400 },
    );
  }

  if (!rateLimit(`notify:${userId || directEmail}`, 60, 60_000)) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }

  const qty = Number(b.qty);
  const price = Number(b.price);
  const notional = Number(b.notional);
  if (!Number.isFinite(qty) || !Number.isFinite(price) || !Number.isFinite(notional)) {
    return NextResponse.json({ error: "invalid numeric trade fields" }, { status: 400 });
  }

  const trade = {
    side,
    market,
    qty,
    price,
    notional,
    strategy: b.strategy ? String(b.strategy).slice(0, 64) : undefined,
    dryRun: Boolean(b.dryRun),
  };

  // Direct-email path (single-user bot): no prefs to consult, just validate & send.
  if (!userId && directEmail) {
    if (!isValidEmailAddress(directEmail)) {
      return NextResponse.json({ error: "invalid email" }, { status: 400 });
    }
    const emailOk = await sendTradeEmail(directEmail, trade);
    return NextResponse.json({ ok: true, email: emailOk });
  }

  // Multi-user path: look up the user's contact + channel preferences in one query.
  const target = await q.getNotifyTarget(userId);
  if (!target) return NextResponse.json({ ok: true, ignored: "unknown user" });

  // Attempt referral settlement if this executed fill is the user's qualifying post-key trade.
  const refSettlement = await trySettleReferralAfterTrade(userId).catch(() => null);
  const refReward = refSettlement?.referralRewarded ?? null;

  const [emailOk, tgRes] = await Promise.all([
    target.email_enabled && target.email
      ? sendTradeEmail(target.email, trade)
      : Promise.resolve(false),
    target.telegram_enabled && target.telegram_chat_id
      ? sendTradeTelegram(target.telegram_chat_id, trade)
      : Promise.resolve({ ok: false } as const),
    refReward?.referrerEmail && refReward.bonusDays > 0
      ? sendBillingEmail(
          refReward.referrerEmail,
          "active",
          `Pro (+${refReward.bonusDays} referral bonus days)`,
        ).catch(() => false)
      : Promise.resolve(false),
  ]);
  return NextResponse.json({
    ok: true,
    email: emailOk,
    telegram: tgRes.ok,
    referralRewarded: Boolean(refReward),
  });
}
