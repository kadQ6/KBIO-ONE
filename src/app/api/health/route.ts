import { NextResponse } from "next/server";
import { withSystem } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await withSystem((tx) => tx`SELECT 1`);
    return NextResponse.json({ status: "ok", db: "ok" });
  } catch {
    return NextResponse.json({ status: "degraded", db: "error" }, { status: 503 });
  }
}
