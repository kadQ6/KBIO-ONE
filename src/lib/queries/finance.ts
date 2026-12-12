import "server-only";
import type { Tx } from "@/lib/db";
import type { HrProjectCost } from "@/lib/domain/hr";
import { loadHrCosts } from "@/lib/queries/hr";
import { projectFinance, type FinAllocation, type FinExpense, type FinInvoice, type FinPo } from "@/lib/domain/finance";
import { serverToday } from "@/lib/time/server";

/** Données financières d'un ou plusieurs projets (sous RLS) et indicateurs calculés en devise projet. */
export async function loadFinance(tx: Tx, projectIds: string[]) {
  if (projectIds.length === 0) return new Map<string, ReturnType<typeof projectFinance> & { hrDetail?: HrProjectCost }>();
  const today = await serverToday();
  const projects = await tx`SELECT id, currency FROM projects WHERE id = ANY(${projectIds}::uuid[])`;
  const contracts = await tx`SELECT project_id, amount_project::text AS a FROM contracts WHERE project_id = ANY(${projectIds}::uuid[])`;
  const budgets = await tx`SELECT DISTINCT ON (b.project_id) b.project_id, (SELECT coalesce(sum(amount), 0)::text FROM budget_lines WHERE budget_id = b.id) AS total
    FROM budgets b WHERE b.project_id = ANY(${projectIds}::uuid[]) AND b.status = 'valide' ORDER BY b.project_id, b.revision_no DESC`;
  const pos = await tx`SELECT po.id, po.project_id, po.status, po.fx_rate::text AS fx_rate,
      coalesce((SELECT json_agg(json_build_object('quantity', l.quantity::text, 'received_qty', l.received_qty::text, 'unit_price', l.unit_price::text, 'tax_pct', l.tax_pct::text))
        FROM po_lines l WHERE l.po_id = po.id), '[]') AS lines
    FROM purchase_orders po WHERE po.project_id = ANY(${projectIds}::uuid[])`;
  const invoices = await tx`SELECT i.id, i.project_id, i.direction, i.kind, i.status, i.po_id, i.amount_ht::text AS amount_ht, i.amount_ttc::text AS amount_ttc,
      i.fx_rate::text AS fx_rate, i.due_date::text AS due_date,
      (SELECT coalesce(sum(amount), 0)::text FROM payment_allocations WHERE invoice_id = i.id) AS allocated,
      (SELECT coalesce(sum(amount_ttc), 0)::text FROM invoices c WHERE c.credited_invoice_id = i.id AND c.status = 'validee') AS credited
    FROM invoices i WHERE i.project_id = ANY(${projectIds}::uuid[]) AND i.status <> 'annulee'`;
  const expenses = await tx`SELECT project_id, status, amount_ttc::text AS amount_ttc, tax_amount::text AS tax_amount, fx_rate::text AS fx_rate
    FROM expenses WHERE project_id = ANY(${projectIds}::uuid[])`;
  const allocations = await tx`SELECT i.project_id, i.direction, a.amount_project::text AS amount_project
    FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id WHERE i.project_id = ANY(${projectIds}::uuid[])`;
  const hr = await loadHrCosts(tx, projects.map((p) => ({ id: String(p.id), currency: String(p.currency) })));

  const out = new Map<string, ReturnType<typeof projectFinance> & { hrDetail?: HrProjectCost }>();
  type R = Record<string, unknown>;
  // Regroupement par projet en une passe (au lieu d'un filtre par projet et par collection)
  const groups = new Map<readonly R[], Map<string, R[]>>();
  for (const rows of [contracts, budgets, pos, invoices, expenses, allocations] as readonly R[][]) {
    const g = new Map<string, R[]>();
    for (const r of rows) { const k = String(r.project_id); const l = g.get(k); if (l) l.push(r); else g.set(k, [r]); }
    groups.set(rows, g);
  }
  for (const p of projects) {
    const pid = String(p.id);
    const by = (rows: readonly R[]): R[] => groups.get(rows)?.get(pid) ?? [];
    out.set(pid, Object.assign(projectFinance({
      currency: String(p.currency), today,
      contracts: by(contracts).map((c) => String(c.a)),
      budget: (by(budgets)[0]?.total as string | undefined) ?? null,
      pos: by(pos) as unknown as FinPo[],
      invoices: by(invoices) as unknown as FinInvoice[],
      expenses: by(expenses) as unknown as FinExpense[],
      allocations: by(allocations) as unknown as FinAllocation[],
      hr: hr.get(pid),
    }), { hrDetail: hr.get(pid) }));
  }
  return out;
}

/** Budget mensuel : prévu (lignes datées du budget validé), engagé (commandes), réalisé (factures fournisseur + frais), en devise projet. */
export async function loadMonthly(tx: Tx, projectId: string, hr?: HrProjectCost) {
  const rows = await tx<{ month: string; planned: string; committed: string; actual: string }[]>`
    WITH b AS (SELECT id FROM budgets WHERE project_id = ${projectId} AND status = 'valide' ORDER BY revision_no DESC LIMIT 1),
    planned AS (SELECT month, sum(amount) AS v FROM budget_lines WHERE budget_id = (SELECT id FROM b) AND month IS NOT NULL GROUP BY month),
    -- Engagé ventilé par mois avec EXACTEMENT les règles de projectFinance (total des mois = engagé de la synthèse) :
    -- commande = max(commandé, facturé sur la commande) au mois de commande (à défaut, de création) ; factures hors commande
    -- et notes de frais approuvées au mois de la pièce.
    committed AS (SELECT month, sum(v) AS v FROM (
        SELECT date_trunc('month', coalesce(po.ordered_on, po.created_at::date))::date AS month,
          greatest(coalesce((SELECT sum(l.quantity * l.unit_price) FROM po_lines l WHERE l.po_id = po.id), 0) * po.fx_rate,
            coalesce((SELECT sum(CASE WHEN i.kind = 'avoir' THEN -1 ELSE 1 END * i.amount_ht * i.fx_rate) FROM invoices i
              WHERE i.po_id = po.id AND i.direction = 'fournisseur' AND i.status = 'validee'), 0)) AS v
        FROM purchase_orders po WHERE po.project_id = ${projectId} AND po.status NOT IN ('demande','annulee')
        UNION ALL
        SELECT date_trunc('month', issue_date)::date, CASE WHEN kind = 'avoir' THEN -1 ELSE 1 END * amount_ht * fx_rate FROM invoices
          WHERE project_id = ${projectId} AND direction = 'fournisseur' AND status = 'validee' AND po_id IS NULL
        UNION ALL
        SELECT date_trunc('month', spent_on)::date, (amount_ttc - tax_amount) * fx_rate FROM expenses
          WHERE project_id = ${projectId} AND status IN ('approuvee','remboursee')) c GROUP BY month),
    actual AS (
      SELECT date_trunc('month', issue_date)::date AS month, sum(CASE WHEN kind = 'avoir' THEN -1 ELSE 1 END * amount_ht * fx_rate) AS v
        FROM invoices WHERE project_id = ${projectId} AND direction = 'fournisseur' AND status = 'validee' GROUP BY 1
      UNION ALL
      SELECT date_trunc('month', spent_on)::date, sum((amount_ttc - tax_amount) * fx_rate) FROM expenses
        WHERE project_id = ${projectId} AND status IN ('approuvee','remboursee') GROUP BY 1),
    months AS (SELECT month FROM planned UNION SELECT month FROM committed UNION SELECT month FROM actual)
    SELECT to_char(m.month, 'YYYY-MM') AS month,
      coalesce((SELECT v FROM planned WHERE month = m.month), 0)::numeric(18,2)::text AS planned,
      coalesce((SELECT v FROM committed WHERE month = m.month), 0)::numeric(18,2)::text AS committed,
      coalesce((SELECT sum(v) FROM actual WHERE month = m.month), 0)::numeric(18,2)::text AS actual
    FROM months m ORDER BY m.month`;
  if (!hr || hr.byMonth.size === 0) return rows;
  // Coût RH : engagé pour chaque mois affecté, réalisé pour les mois écoulés (mois courant inclus)
  const cur = (await serverToday()).slice(0, 7);
  const out = new Map(rows.map((r) => [r.month, { ...r }]));
  for (const [m, v] of hr.byMonth) {
    const k = m.slice(0, 7);
    const r = out.get(k) ?? { month: k, planned: "0", committed: "0", actual: "0" };
    r.committed = v.plus(r.committed).toFixed(2);
    if (k <= cur) r.actual = v.plus(r.actual).toFixed(2);
    out.set(k, r);
  }
  return [...out.values()].sort((a, b) => a.month.localeCompare(b.month));
}
