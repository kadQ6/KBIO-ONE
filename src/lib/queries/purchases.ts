import type { Tx } from "@/lib/db";
import { periodStart, SCOPE_PERIODS } from "@/lib/domain/scope";

export const PURCHASE_GRID_STATUSES = ["demande", "approuvee", "envoyee", "recue_partielle", "recue", "annulee"] as const;
export interface PurchaseGridFilters { q: string | null; status: string | null; project: string | null; entity: string | null; country?: string | null; since?: string | null }

/** Lignes de commande tous projets (RLS : achats visibles), filtrées, bornées. */
export function loadPurchaseLines(tx: Tx, f: PurchaseGridFilters, limit = 500) {
  const like = f.q ? `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  return tx`SELECT l.id, l.line_no, l.designation, l.quantity::text AS quantity, l.unit, l.unit_price::text AS unit_price, l.tax_pct::text AS tax_pct,
      l.received_qty::text AS received_qty, round(l.quantity * l.unit_price, 2)::text AS amount_ht,
      po.id AS po_id, po.reference, po.status, po.currency, po.ordered_on::text AS ordered_on, p.id AS project_id, p.code AS project_code,
      le.code AS entity_code, o.name AS supplier
    FROM po_lines l JOIN purchase_orders po ON po.id = l.po_id JOIN projects p ON p.id = po.project_id
    JOIN legal_entities le ON le.id = p.legal_entity_id JOIN organizations o ON o.id = po.supplier_org_id
    WHERE ${f.status ? tx`po.status = ${f.status}` : tx`po.status <> 'annulee'`}
      AND ${f.project ? tx`p.id = ${f.project}` : tx`true`}
      AND ${f.entity ? tx`p.legal_entity_id = ${f.entity}` : tx`true`}
      AND ${f.country ? tx`p.country = ${f.country}` : tx`true`}
      AND ${f.since ? tx`po.created_at >= ${f.since}::date` : tx`true`}
      AND ${like ? tx`(l.designation ILIKE ${like} OR po.reference ILIKE ${like} OR o.name ILIKE ${like})` : tx`true`}
    ORDER BY po.created_at DESC, po.reference, l.line_no LIMIT ${limit}`;
}

export function parseGridFilters(sp: { q?: string; status?: string; project?: string; entity?: string; periode?: string }): PurchaseGridFilters {
  const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
  return {
    q: sp.q?.trim().slice(0, 100) || null,
    status: (PURCHASE_GRID_STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : null,
    project: uuid(sp.project), entity: uuid(sp.entity),
    since: periodStart(sp.periode && (SCOPE_PERIODS as readonly string[]).includes(sp.periode) ? sp.periode : null, new Date().toISOString().slice(0, 10)),
  };
}
