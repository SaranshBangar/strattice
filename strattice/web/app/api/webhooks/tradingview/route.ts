import { NextResponse } from "next/server";
import { enqueueTradingViewSignal, resolveWebhookToken } from "@/lib/webhooks";
import { isPricingEnforced, isProTier } from "@/lib/pricing";
import { rateLimitStore } from "@/lib/rate-limit-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function normalizeWebhookMarket(rawMarket: string, exchange: string): string | null {
  const m = rawMarket.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (!m) return null;
  if (/^[BI]-[A-Z0-9]{1,15}_[A-Z0-9]{1,15}$/.test(m)) {
    return m;
  }
  const usdt = /^([A-Z0-9]{2,12})USDT$/.exec(m);
  if (usdt) {
    return exchange === "binance" ? `B-${usdt[1]}_USDT` : `I-${usdt[1]}_INR`;
  }
  const inr = /^([A-Z0-9]{2,12})INR$/.exec(m);
  if (inr) {
    return exchange === "binance" ? `B-${inr[1]}_USDT` : `I-${inr[1]}_INR`;
  }
  return null;
}

export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  const rawText = await req.text().catch(() => "");
  if (rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid JSON payload" },
        { status: 400 },
      );
    }
  }

  const url = new URL(req.url);
  const suppliedToken = String(
    req.headers.get("x-webhook-token") ??
      body.secret ??
      url.searchParams.get("token") ??
      "",
  ).trim();
  if (!suppliedToken || suppliedToken.length < 16) {
    return NextResponse.json(
      { ok: false, error: "Missing or invalid webhook token" },
      { status: 401 },
    );
  }

  const resolved = await resolveWebhookToken(suppliedToken);
  if (!resolved) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized webhook token" },
      { status: 401 },
    );
  }
  if (!resolved.enabled) {
    return NextResponse.json(
      { ok: false, error: "Webhook integration is paused in Settings" },
      { status: 403 },
    );
  }
  if (isPricingEnforced() && !isProTier(resolved.tier)) {
    return NextResponse.json(
      { ok: false, error: "TradingView webhooks require Strattice Pro" },
      { status: 403 },
    );
  }
  if (!resolved.botActive) {
    return NextResponse.json(
      { ok: false, error: "Turn your bot ON in Account before sending signals" },
      { status: 409 },
    );
  }

  const rl = await rateLimitStore.consume(`tv:${resolved.userId}`, {
    window: 60,
    max: 30,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, error: "Rate limited" },
      {
        status: 429,
        headers: rl.retryAfter ? { "Retry-After": String(rl.retryAfter) } : {},
      },
    );
  }

  const actionRaw = String(body.action ?? body.side ?? "").trim().toLowerCase();
  if (actionRaw !== "buy" && actionRaw !== "sell") {
    return NextResponse.json(
      { ok: false, error: "action must be 'buy' or 'sell'" },
      { status: 400 },
    );
  }

  const marketRaw = String(body.market ?? body.ticker ?? body.symbol ?? "");
  const market = normalizeWebhookMarket(marketRaw, resolved.exchange);
  if (!market) {
    return NextResponse.json(
      {
        ok: false,
        error: "market/ticker required (e.g. I-BTC_INR, B-BTC_USDT, BTCUSDT)",
      },
      { status: 400 },
    );
  }

  const note =
    typeof body.note === "string"
      ? body.note.slice(0, 160)
      : typeof body.comment === "string"
        ? body.comment.slice(0, 160)
        : null;

  const id = await enqueueTradingViewSignal({
    userId: resolved.userId,
    market,
    action: actionRaw,
    source: "tradingview",
    note,
  });

  return NextResponse.json({
    ok: true,
    signalId: id,
    market,
    action: actionRaw,
    status: "queued",
  });
}
