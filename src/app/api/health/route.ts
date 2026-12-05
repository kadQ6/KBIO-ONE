import { NextResponse } from "next/server";
import { withSystem } from "@/lib/db";
import { checkStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

/** Santé : base + stockage des pièces. Aucun détail de configuration exposé. */
export async function GET() {
  const db = await withSystem((tx) => tx`SELECT 1`).then(() => "ok", () => "error");
  const st = await checkStorage().catch(() => ({ driver: "unknown", ok: false }));
  const ok = db === "ok" && st.ok;
  return NextResponse.json({ status: ok ? "ok" : "degraded", db, storage: st.ok ? "ok" : "error", storage_driver: st.driver }, { status: ok ? 200 : 503 });
}
