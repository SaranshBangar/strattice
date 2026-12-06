import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isValidPromoCodeFormat, normalizePromoCode } from "@/lib/coupons";
import { clientIp } from "@/lib/rate-limit";
import { rateLimitStore } from "@/lib/rate-limit-store";

function allowedOrigins(): Set<string> {
  const set = new Set<string>([
    "https://www.strattice.in",
    "https://strattice.in",
  ]);
  if (process.env.BETTER_AUTH_URL) {
    try {
      set.add(new URL(process.env.BETTER_AUTH_URL).origin);
    } catch {
      // ignore invalid env
    }
  }
  if (process.env.NODE_ENV !== "production") {
    set.add("http://localhost:3000");
  }
  return set;
}

export async function POST(req: Request) {
  const rl = await rateLimitStore.consume(`ref:${clientIp(req)}`, {
    window: 60,
    max: 30,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, error: "rate limited" },
      { status: 429, headers: rl.retryAfter ? { "Retry-After": String(rl.retryAfter) } : {} },
    );
  }
  const originHeader = req.headers.get("origin");
  const refererHeader = req.headers.get("referer");
  const allowed = allowedOrigins();

  let originOk = false;
  if (originHeader) {
    originOk = allowed.has(originHeader);
  } else if (refererHeader) {
    try {
      originOk = allowed.has(new URL(refererHeader).origin);
    } catch {
      originOk = false;
    }
  }
  if (!originOk) {
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!ct.includes("application/json")) {
    return NextResponse.json({ ok: false }, { status: 415 });
  }

  let code = "";
  try {
    const body = await req.json();
    code = normalizePromoCode(String(body?.code ?? ""));
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  if (!isValidPromoCodeFormat(code)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  // First-touch attribution: preserve an existing referral cookie if already set.
  const store = await cookies();
  const existing = store.get("strattice_ref")?.value;
  if (existing && isValidPromoCodeFormat(normalizePromoCode(existing))) {
    return NextResponse.json({ ok: true, code: normalizePromoCode(existing) });
  }

  const res = NextResponse.json({ ok: true, code });
  res.cookies.set("strattice_ref", code, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 30 * 24 * 60 * 60,
    secure: process.env.NODE_ENV === "production",
  });
  return res;
}
