import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { sendOpsAlertEmail } from "@/lib/email";
import { rateLimitStore } from "@/lib/rate-limit-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function bearerMatches(authHeader: string | null, expected: string): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ") || !expected) {
    return false;
  }
  const supplied = authHeader.slice(7).trim();
  if (!supplied) return false;
  const a = createHash("sha256").update(supplied).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const secret =
    (process.env.OPS_ALERT_SECRET || process.env.D1_GATEWAY_TOKEN || "").trim();
  if (!bearerMatches(req.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const lim = await rateLimitStore.consume("ops-alert-email", {
    window: 3600,
    max: 20,
  });
  if (!lim.allowed) {
    return NextResponse.json(
      { error: "rate limited" },
      {
        status: 429,
        headers: lim.retryAfter ? { "Retry-After": String(lim.retryAfter) } : {},
      },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }

  const key = String(body.key || "").trim().slice(0, 64);
  const statusRaw = String(body.status || "error").toLowerCase();
  const message = String(body.message || "").trim().slice(0, 400);
  if (!key || !message) {
    return NextResponse.json(
      { error: "key and message required" },
      { status: 400 },
    );
  }
  const status =
    statusRaw === "down" ||
    statusRaw === "recovered" ||
    statusRaw === "error" ||
    statusRaw === "test"
      ? statusRaw
      : "error";

  const details =
    body.details && typeof body.details === "object" && !Array.isArray(body.details)
      ? (body.details as Record<string, unknown>)
      : undefined;

  const res = await sendOpsAlertEmail({ key, status, message, details });
  if (!res.ok) {
    return NextResponse.json(res, { status: 502 });
  }
  return NextResponse.json(res);
}
