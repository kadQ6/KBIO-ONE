import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { loadPurchaseLines, parseGridFilters } from "@/lib/queries/purchases";
import { writeWorkbook } from "@/lib/spreadsheet";
import { serverToday } from "@/lib/time/server";

/** Export Excel du tableau achats (mêmes filtres et même périmètre RLS que l'écran). */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  if (!can(user.role, "purchases.view")) return new Response("Not found", { status: 404 });
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const rows = await dbAsCurrentUser((tx) => loadPurchaseLines(tx, parseGridFilters(sp), 5000));
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const buf = await writeWorkbook([{
    name: "Achats",
    header: ["Entité", "Projet", "Commande", "Statut", "Fournisseur", "Ligne", "Désignation", "Quantité", "Unité", "PU HT", "TVA %", "Total HT", "Reçu", "Devise"],
    rows: rows.map((r) => [r.entity_code, r.project_code, r.reference, r.status, r.supplier, n(r.line_no), r.designation, n(r.quantity), r.unit ?? null,
      n(r.unit_price), n(r.tax_pct), n(r.amount_ht), n(r.received_qty), r.currency] as (string | number | null)[]),
    widths: [10, 16, 16, 14, 24, 6, 40, 10, 8, 12, 8, 14, 10, 8],
  }]);
  return new Response(new Uint8Array(buf), { headers: {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="achats-${(await serverToday())}.xlsx"`,
  } });
}
