import { NextResponse } from "next/server";
import { getUsdRates } from "@/lib/fx";

export async function GET() {
  const snap = await getUsdRates();
  return NextResponse.json(
    {
      base: "USD",
      rates: snap.rates,
      updatedAt: snap.updatedAt,
      source: snap.source,
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    },
  );
}
