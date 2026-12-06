import { NextResponse } from "next/server";
import { isValidPromoCodeFormat, normalizePromoCode } from "@/lib/coupons";

export async function POST(req: Request) {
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
