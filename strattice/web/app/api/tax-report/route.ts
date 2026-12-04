import { NextResponse } from "next/server";
import { getUser } from "@/lib/session";
import {
  financialYear,
  financialYearBounds,
  taxReportRows,
} from "@/lib/queries";
import { csvCell } from "@/lib/csv";

export const dynamic = "force-dynamic";

// Downloadable CSV of every LIVE sell leg in an Indian financial year - the raw
// material for Schedule VDA. One row per taxable disposal; DRY_RUN never appears.
export async function GET(req: Request) {
  const user = await getUser();
  if (!user)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // ?fy=2026 selects FY 2026-27 (Apr 1 00:00 IST .. Mar 31 23:59:59 IST); default is current FY.
  const url = new URL(req.url);
  const fyParam = url.searchParams.get("fy");
  const now = new Date();
  let fy = financialYear(now);
  if (fyParam) {
    const y = Number(fyParam);
    if (!Number.isInteger(y) || y < 2020 || y > now.getUTCFullYear() + 1) {
      return NextResponse.json({ error: "invalid fy" }, { status: 400 });
    }
    fy = financialYearBounds(y);
  }

  const rows = await taxReportRows(user.id, fy.startISO, fy.endISO);
  const head = [
    "time_utc",
    "market",
    "quote_currency",
    "strategy",
    "qty",
    "sale_price",
    "sale_consideration",
    "realized_pnl",
    "tds_withheld",
  ];
  const lines = rows.map((r) => {
    const quoteCurrency = /_USDT$/i.test(r.market) ? "USDT" : "INR";
    return [
      r.ts,
      r.market,
      quoteCurrency,
      r.strategy,
      r.qty,
      r.price,
      r.notional,
      r.realized_pnl,
      r.tds,
    ]
      .map(csvCell)
      .join(",");
  });
  const csv = [head.join(","), ...lines].join("\n") + "\n";

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="vda-sells-${fy.startYear}-${fy.endYear}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
