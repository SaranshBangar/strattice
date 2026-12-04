import { NextResponse } from "next/server";
import { getUser } from "@/lib/session";
import { isAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getUser();
  return NextResponse.json(
    { admin: !!user && !!user.emailVerified && isAdmin(user.email) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
