import { NextResponse, type NextRequest } from "next/server";
import { runMaintenance } from "@/lib/ops/maintenance";
import { cronAuthorized } from "@/lib/ops/cron-auth";

export const dynamic = "force-dynamic";

/** Purge planifiée des données techniques expirées (voir `retention()`). */
export async function GET(req: NextRequest) {
  if (!cronAuthorized(req.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ deleted: await runMaintenance() });
}
