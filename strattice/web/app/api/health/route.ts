import { NextResponse } from "next/server";
import { d1First } from "@/lib/d1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEALTH_TTL_MS = 5_000;
let lastOkTs = 0;

export async function GET() {
  try {
    const now = Date.now();
    if (now - lastOkTs > HEALTH_TTL_MS) {
      await d1First("select 1 as ok");
      lastOkTs = now;
    }
    return NextResponse.json(
      { ok: true, ts: Math.floor(now / 1000) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[health] D1 check failed:", (err as Error).message);
    return NextResponse.json(
      { ok: false },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
