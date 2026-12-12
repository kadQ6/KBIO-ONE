import { NextResponse } from "next/server";
import { withSystem } from "@/lib/db";
import { checkStorage } from "@/lib/storage";
import { appVersion } from "@/lib/version";

export const dynamic = "force-dynamic";

/**
 * Santé : base + stockage des pièces, et version en service (audit 2026-12 : commit déployé et dernière migration appliquée,
 * comparée à la dernière migration livrée dans l'image). Aucun secret ni détail de configuration exposé.
 * Une base en retard sur le code n'est pas une panne (statut 200) mais est signalée par migrations.up_to_date = false.
 */
export async function GET() {
  const db = await withSystem((tx) => tx`SELECT 1`).then(() => "ok", () => "error");
  const st = await checkStorage().catch(() => ({ driver: "unknown", ok: false }));
  const v = await appVersion();
  const ok = db === "ok" && st.ok;
  return NextResponse.json({
    status: ok ? "ok" : "degraded", db, storage: st.ok ? "ok" : "error", storage_driver: st.driver,
    commit: v.commit ?? "unknown",
    migrations: { applied: v.appliedMigration, expected: v.expectedMigration, up_to_date: v.upToDate },
  }, { status: ok ? 200 : 503 });
}
