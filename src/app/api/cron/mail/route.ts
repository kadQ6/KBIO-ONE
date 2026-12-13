import { NextResponse, type NextRequest } from "next/server";
import { syncAllMail } from "@/lib/connectors/inbox-service";
import { cronAuthorized } from "@/lib/ops/cron-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Passage planifié (service `cron` de deploy/docker-compose.yml) : `Authorization: Bearer $CRON_SECRET`. Refusé si le secret n'est pas configuré. */
export async function GET(req: NextRequest) {
  if (!cronAuthorized(req.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await syncAllMail());
}
