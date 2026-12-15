import "server-only";
import { cookies, headers } from "next/headers";
import { bindReferralFromCookie } from "./coupon-queries";

/** Bind `strattice_ref` attribution cookie to the user's `referrals` row (idempotent). */
export async function bindReferralCookieIfPresent(user: {
  id: string;
  email: string;
}): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const rawCode = cookieStore.get("strattice_ref")?.value ?? "";
    if (!rawCode.trim()) return false;
    const h = await headers();
    const rawIp =
      h.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ||
      h.get("cf-connecting-ip")?.trim() ||
      h.get("x-real-ip")?.trim() ||
      h.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      null;
    return await bindReferralFromCookie({
      userId: user.id,
      userEmail: user.email,
      rawCode,
      rawIp,
    });
  } catch {
    return false;
  }
}
