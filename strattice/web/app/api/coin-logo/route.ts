// Back-compat same-origin coin logo endpoint serving self-hosted PNGs from
// public/coins/ so zero external image CDNs are called at runtime.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { coinFor } from "@/lib/coins";
import { rateLimit, clientIp } from "@/lib/rate-limit";

export async function GET(req: Request) {
  if (!rateLimit(`coinlogo:${clientIp(req)}`, 240, 60_000)) {
    return NextResponse.json(
      { error: "rate limited" },
      { status: 429, headers: { "Retry-After": "60" } },
    );
  }

  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") || "").toUpperCase().trim();
  if (!/^[A-Z0-9_-]{2,24}$/.test(symbol)) {
    return NextResponse.json({ error: "invalid symbol" }, { status: 400 });
  }
  const coin = coinFor(symbol);
  if (!coin) {
    return NextResponse.json({ error: "unknown coin" }, { status: 404 });
  }

  const filePath = path.join(
    process.cwd(),
    "public",
    "coins",
    `${coin.symbol.toLowerCase()}.png`,
  );
  try {
    const body = await readFile(filePath);
    return new NextResponse(body, {
      headers: {
        "content-type": "image/png",
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
        "cache-control":
          "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
      },
    });
  } catch {
    return NextResponse.json({ error: "logo unavailable" }, { status: 404 });
  }
}
