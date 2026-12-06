import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { PURCHASE_VIEWS, parsePurchaseFilters, poLineRows, poRows, quoteRows, rfqRows, type PurchaseView } from "@/lib/queries/purchasing";
import { writeWorkbook } from "@/lib/spreadsheet";

type Cell = string | number | null;
const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const s = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const MAX = 10_000;

/** Export Excel de la vue Achats affichée (mêmes filtres, sous RLS), une feuille, valeurs numériques modifiables. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  if (!can(user.role, "purchases.view")) return new Response("Not found", { status: 404 });
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const view: PurchaseView = (PURCHASE_VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as PurchaseView) : "commandes";
  const f = parsePurchaseFilters(sp);
  const sheet = await dbAsCurrentUser(async (tx) => {
    if (view === "commandes") {
      const r = await poRows(tx, f, MAX);
      return { name: "Commandes", widths: [16, 16, 30, 28, 14, 11, 14, 7, 14, 14, 14, 7],
        header: ["Référence", "Projet", "Intitulé projet", "Fournisseur", "Statut", "Date", "Poste", "Devise", "Montant HT", "Reçu HT", "Facturé HT", "Lignes"],
        rows: r.map((x): Cell[] => [s(x.reference), s(x.project_code), s(x.project_title), s(x.supplier), s(x.status), s(x.ordered_on), s(x.budget_category), s(x.currency), n(x.amount_ht), n(x.received_ht), n(x.invoiced_ht), n(x.line_count)]) };
    }
    if (view === "lignes") {
      const r = await poLineRows(tx, f, MAX);
      return { name: "Lignes de commande", widths: [16, 16, 28, 6, 50, 10, 8, 12, 8, 14, 7, 10, 10, 14],
        header: ["Commande", "Projet", "Fournisseur", "N°", "Désignation", "Quantité", "Unité", "PU HT", "TVA %", "Montant HT", "Devise", "Reçu", "Reste", "Statut"],
        rows: r.map((x): Cell[] => [s(x.reference), s(x.project_code), s(x.supplier), n(x.line_no), s(x.designation), n(x.quantity), s(x.unit), n(x.unit_price), n(x.tax_pct), n(x.amount_ht), s(x.currency), n(x.received_qty), n(x.remaining_qty), s(x.status)]) };
    }
    if (view === "consultations") {
      const r = await rfqRows(tx, f, MAX);
      return { name: "Consultations", widths: [36, 36, 14, 11, 11, 10, 10, 10, 10, 10, 8, 60],
        header: ["Consultation", "Opportunité", "Lot", "Échéance", "Statut", "Fournisseurs", "En attente", "Réponses", "Déclinées", "Relances", "Devis", "Fournisseurs consultés"],
        rows: r.map((x): Cell[] => [s(x.title), s(x.opportunity), s(x.lot), s(x.due_date), s(x.status), n(x.suppliers), n(x.waiting), n(x.answered), n(x.declined), n(x.reminders), n(x.quotes), s(x.supplier_names)]) };
    }
    const r = await quoteRows(tx, f, MAX);
    return { name: "Devis fournisseurs", widths: [28, 36, 16, 11, 11, 7, 14, 14, 7, 10, 10, 9, 24, 9, 9, 10],
      header: ["Fournisseur", "Opportunité", "Réf. devis", "Date", "Validité", "Devise", "Montant HT (hors options)", "Options HT", "Lignes", "Délai (j)", "Garantie (mois)", "Incoterm", "Paiement", "Transport", "Formation", "Statut"],
      rows: r.map((x): Cell[] => [s(x.supplier), s(x.opportunity), s(x.quote_ref), s(x.quote_date), s(x.validity_date), s(x.currency), n(x.amount_ht), n(x.options_ht), n(x.line_count), n(x.lead_time_days), n(x.warranty_months), s(x.incoterm), s(x.payment_terms), x.transport_included ? "oui" : "non", x.training_included ? "oui" : "non", s(x.status)]) };
  });
  const buf = await writeWorkbook([sheet]);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="KBIO-ACHATS-${view.toUpperCase()}-${day}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
