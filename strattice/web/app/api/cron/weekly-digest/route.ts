// Weekly Sunday founder metrics digest endpoint.
// Triggered every Sunday at 03:30 UTC (09:00 AM IST) by Vercel Cron, or manually
// via INTERNAL_API_KEY / CRON_SECRET Bearer auth.
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { ADMIN_EMAIL } from "@/lib/admin";
import { sendWeeklyFounderDigestEmail } from "@/lib/email";
import * as q from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function secretMatches(supplied: string | null, expected: string): boolean {
  if (!supplied) return false;
  const a = createHash("sha256").update(supplied).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function isAuthorized(req: Request): boolean {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const internalKey = process.env.INTERNAL_API_KEY?.trim();
  const authHeader = req.headers.get("authorization") ?? "";
  const bearer = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : null;
  const xKey = req.headers.get("x-internal-key")?.trim() ?? null;

  if (cronSecret && secretMatches(bearer, cronSecret)) return true;
  if (internalKey && secretMatches(xKey, internalKey)) return true;
  return false;
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const digest = await q.getWeeklyFounderDigest();
  const res = await sendWeeklyFounderDigestEmail(ADMIN_EMAIL, digest);
  const subject = `Strattice Weekly Digest (${digest.windowLabel}): +${digest.newUsers7d} users, +${digest.newPaying7d} paying`;

  await q
    .logAdminEmailSend({
      kind: "digest:weekly",
      subject,
      recipientCount: 1,
      deliveredCount: res.ok ? 1 : 0,
      failedCount: res.ok ? 0 : 1,
      provider: res.provider,
      sentBy: "cron:sunday",
    })
    .catch((e) =>
      console.error("[cron/weekly-digest] failed to log send:", (e as Error).message),
    );

  return NextResponse.json(
    {
      ok: res.ok,
      to: ADMIN_EMAIL,
      provider: res.provider,
      error: res.error,
      digest,
    },
    { status: res.ok ? 200 : 502 },
  );
}
