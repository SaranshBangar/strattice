import { NextResponse } from "next/server";
import { d1First } from "@/lib/d1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await d1First("select 1 as ok");
    return NextResponse.json(
      { ok: true, ts: Math.floor(Date.now() / 1000) },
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
