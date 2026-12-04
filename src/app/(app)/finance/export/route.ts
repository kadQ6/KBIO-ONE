import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { writeWorkbook } from "@/lib/spreadsheet";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
type Cell = string | number | null;
const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const s = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** Export comptable (pièces, règlements, affectations) sur une période, sous RLS. Aucune écriture comptable générée. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  if (!can(user.role, "finance.view")) return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const from = url.searchParams.get("from") ?? "", to = url.searchParams.get("to") ?? "";
  const entity = url.searchParams.get("entity");
  if (!DAY.test(from) || !DAY.test(to) || (entity && !/^[0-9a-f-]{36}$/i.test(entity))) return new Response("Bad request", { status: 400 });
  const sheets = await dbAsCurrentUser(async (tx) => {
    const inv = await tx`SELECT le.code AS entity, p.code AS project, i.direction, i.kind, i.number, i.issue_date::text, i.due_date::text, o.name AS org, i.currency,
        i.amount_ht::text, i.tax_amount::text, i.amount_ttc::text, i.fx_rate::text, i.fx_date::text, i.fx_source, p.currency AS project_currency,
        round(i.amount_ht * i.fx_rate, 2)::text AS ht_project, i.status, po.reference AS po
      FROM invoices i JOIN projects p ON p.id = i.project_id JOIN legal_entities le ON le.id = p.legal_entity_id JOIN organizations o ON o.id = i.org_id
      LEFT JOIN purchase_orders po ON po.id = i.po_id
      WHERE i.status <> 'brouillon' AND i.issue_date BETWEEN ${from} AND ${to} AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`}
      ORDER BY i.issue_date, i.number`;
    const pay = await tx`SELECT le.code AS entity, p.paid_on::text, p.direction, o.name AS org, p.currency, p.amount::text, p.method, p.reference, ba.name AS account,
        (SELECT string_agg(i.number || ' (' || a.amount || ')', ', ') FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id WHERE a.payment_id = p.id) AS allocations
      FROM payments p JOIN legal_entities le ON le.id = p.legal_entity_id JOIN organizations o ON o.id = p.org_id LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id
      WHERE p.paid_on BETWEEN ${from} AND ${to} AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`} ORDER BY p.paid_on`;
    const exp = await tx`SELECT le.code AS entity, pr.code AS project, e.spent_on::text, u.full_name AS employee, e.category, e.label, e.currency, e.amount_ttc::text, e.tax_amount::text, e.fx_rate::text, e.status
      FROM expenses e JOIN projects pr ON pr.id = e.project_id JOIN legal_entities le ON le.id = pr.legal_entity_id LEFT JOIN users u ON u.id = e.employee_id
      WHERE e.status IN ('approuvee','remboursee') AND e.spent_on BETWEEN ${from} AND ${to} AND ${entity ? tx`pr.legal_entity_id = ${entity}` : tx`true`} ORDER BY e.spent_on`;
    return [
      { name: "Factures", header: ["Entité", "Projet", "Sens", "Type", "Numéro", "Date", "Échéance", "Tiers", "Devise", "HT", "TVA", "TTC", "Taux", "Date taux", "Source taux", "Devise projet", "HT devise projet", "Statut", "Commande"],
        rows: inv.map((r): Cell[] => [s(r.entity), s(r.project), s(r.direction), s(r.kind), s(r.number), s(r.issue_date), s(r.due_date), s(r.org), s(r.currency), n(r.amount_ht), n(r.tax_amount), n(r.amount_ttc), n(r.fx_rate), s(r.fx_date), s(r.fx_source), s(r.project_currency), n(r.ht_project), s(r.status), s(r.po)]),
        widths: [8, 16, 11, 8, 14, 11, 11, 28, 6, 12, 10, 12, 10, 11, 18, 8, 14, 9, 14] },
      { name: "Règlements", header: ["Entité", "Date", "Sens", "Tiers", "Devise", "Montant", "Mode", "Référence", "Compte", "Affectations"],
        rows: pay.map((r): Cell[] => [s(r.entity), s(r.paid_on), s(r.direction), s(r.org), s(r.currency), n(r.amount), s(r.method), s(r.reference), s(r.account), s(r.allocations)]),
        widths: [8, 11, 13, 28, 6, 12, 10, 16, 18, 40] },
      { name: "Notes de frais", header: ["Entité", "Projet", "Date", "Salarié", "Catégorie", "Libellé", "Devise", "TTC", "TVA", "Taux", "Statut"],
        rows: exp.map((r): Cell[] => [s(r.entity), s(r.project), s(r.spent_on), s(r.employee), s(r.category), s(r.label), s(r.currency), n(r.amount_ttc), n(r.tax_amount), n(r.fx_rate), s(r.status)]),
        widths: [8, 16, 11, 20, 12, 36, 6, 12, 10, 10, 11] },
    ];
  });
  const buf = await writeWorkbook(sheets);
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="export-finances-${from}-${to}.xlsx"`,
      "Cache-Control": "private, no-store",
    },
  });
}
