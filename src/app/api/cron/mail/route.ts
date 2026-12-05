import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { syncAllMail } from "@/lib/connectors/inbox-service";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Passage planifié (ex. Vercel Cron) : `Authorization: Bearer $CRON_SECRET`. Refusé si le secret n'est pas configuré. */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret ?? ""}`);
  if (!secret || secret.length < 16 || got.length !== want.length || !timingSafeEqual(got, want)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const r = await syncAllMail();
  return NextResponse.json(r);
}
