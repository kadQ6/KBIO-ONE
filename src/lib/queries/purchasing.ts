import type { Tx } from "@/lib/db";
import { PO_STATUSES } from "@/lib/domain/finance";

/**
 * Requêtes du module Achats (vue transverse, tous projets / toutes opportunités), partagées par la page et l'export Excel.
 * Exécutées sous RLS (dbAsCurrentUser) : l'utilisateur ne voit que les projets et opportunités autorisés.
 */

export const PURCHASE_VIEWS = ["commandes", "lignes", "consultations", "devis"] as const;
export type PurchaseView = (typeof PURCHASE_VIEWS)[number];

export interface PurchaseFilters { q: string | null; status: string | null; project: string | null; supplier: string | null; currency: string | null }

const UUID = /^[0-9a-f-]{36}$/i;
export function parsePurchaseFilters(sp: Record<string, string | undefined>): PurchaseFilters {
  const q = sp.q?.trim().slice(0, 100) || null;
  return {
    q,
    status: (PO_STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : null,
    project: sp.project && UUID.test(sp.project) ? sp.project : null,
    supplier: sp.supplier && UUID.test(sp.supplier) ? sp.supplier : null,
    currency: sp.currency && /^[A-Z]{3}$/.test(sp.currency) ? sp.currency : null,
  };
}

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Commandes : montant HT, part reçue (en valeur) et facturée, une ligne par commande. */
export function poRows(tx: Tx, f: PurchaseFilters, limit: number, offset = 0) {
  return tx`
    SELECT po.id, po.reference, po.status, po.ordered_on::text, po.currency, po.budget_category, po.project_id, po.notes,
      p.code AS project_code, p.title AS project_title, s.id AS supplier_id, s.name AS supplier,
      coalesce(l.ht, 0)::text AS amount_ht, coalesce(l.received, 0)::text AS received_ht, coalesce(l.n, 0)::int AS line_count,
      coalesce((SELECT sum(i.amount_ht) FROM invoices i WHERE i.po_id = po.id AND i.status <> 'brouillon'), 0)::text AS invoiced_ht
    FROM purchase_orders po
    JOIN projects p ON p.id = po.project_id
    JOIN organizations s ON s.id = po.supplier_org_id
    LEFT JOIN LATERAL (SELECT sum(pl.quantity * pl.unit_price) AS ht, sum(pl.received_qty * pl.unit_price) AS received, count(*) AS n
      FROM po_lines pl WHERE pl.po_id = po.id) l ON true
    WHERE ${f.status ? tx`po.status = ${f.status}` : tx`true`}
      AND ${f.project ? tx`po.project_id = ${f.project}` : tx`true`}
      AND ${f.supplier ? tx`po.supplier_org_id = ${f.supplier}` : tx`true`}
      AND ${f.currency ? tx`po.currency = ${f.currency}` : tx`true`}
      AND ${f.q ? tx`(po.reference ILIKE ${like(f.q)} OR s.name ILIKE ${like(f.q)} OR p.code ILIKE ${like(f.q)} OR p.title ILIKE ${like(f.q)})` : tx`true`}
    ORDER BY po.ordered_on DESC NULLS FIRST, po.created_at DESC
    LIMIT ${limit} OFFSET ${offset}`;
}

/** Totaux par devise (jamais additionnés entre devises) sur l'ensemble filtré, commandes annulées exclues. */
export function poTotals(tx: Tx, f: PurchaseFilters) {
  return tx<{ currency: string; n: number; ht: string; received: string; to_approve: number }[]>`
    SELECT po.currency, count(DISTINCT po.id)::int AS n, coalesce(sum(pl.quantity * pl.unit_price), 0)::text AS ht,
      coalesce(sum(pl.received_qty * pl.unit_price), 0)::text AS received,
      count(DISTINCT po.id) FILTER (WHERE po.status = 'demande')::int AS to_approve
    FROM purchase_orders po JOIN organizations s ON s.id = po.supplier_org_id JOIN projects p ON p.id = po.project_id
    LEFT JOIN po_lines pl ON pl.po_id = po.id
    WHERE po.status <> 'annulee'
      AND ${f.status ? tx`po.status = ${f.status}` : tx`true`}
      AND ${f.project ? tx`po.project_id = ${f.project}` : tx`true`}
      AND ${f.supplier ? tx`po.supplier_org_id = ${f.supplier}` : tx`true`}
      AND ${f.currency ? tx`po.currency = ${f.currency}` : tx`true`}
      AND ${f.q ? tx`(po.reference ILIKE ${like(f.q)} OR s.name ILIKE ${like(f.q)} OR p.code ILIKE ${like(f.q)} OR p.title ILIKE ${like(f.q)})` : tx`true`}
    GROUP BY po.currency ORDER BY po.currency`;
}

/** Lignes de commande : vue « tableur » article par article, avec reste à recevoir. */
export function poLineRows(tx: Tx, f: PurchaseFilters, limit: number, offset = 0) {
  return tx`
    SELECT pl.id, pl.line_no, pl.designation, pl.quantity::text, pl.unit, pl.unit_price::text, pl.tax_pct::text, pl.received_qty::text,
      (pl.quantity * pl.unit_price)::text AS amount_ht, (pl.quantity - pl.received_qty)::text AS remaining_qty,
      po.id AS po_id, po.reference, po.status, po.currency, po.project_id, p.code AS project_code, s.name AS supplier
    FROM po_lines pl
    JOIN purchase_orders po ON po.id = pl.po_id
    JOIN projects p ON p.id = po.project_id
    JOIN organizations s ON s.id = po.supplier_org_id
    WHERE ${f.status ? tx`po.status = ${f.status}` : tx`po.status <> 'annulee'`}
      AND ${f.project ? tx`po.project_id = ${f.project}` : tx`true`}
      AND ${f.supplier ? tx`po.supplier_org_id = ${f.supplier}` : tx`true`}
      AND ${f.currency ? tx`po.currency = ${f.currency}` : tx`true`}
      AND ${f.q ? tx`(pl.designation ILIKE ${like(f.q)} OR po.reference ILIKE ${like(f.q)} OR s.name ILIKE ${like(f.q)} OR p.code ILIKE ${like(f.q)})` : tx`true`}
    ORDER BY po.ordered_on DESC NULLS FIRST, po.reference, pl.line_no
    LIMIT ${limit} OFFSET ${offset}`;
}

/** Consultations fournisseurs : état des demandes de prix par fournisseur (envoyées, relancées, réponses). */
export function rfqRows(tx: Tx, f: PurchaseFilters, limit: number, offset = 0) {
  return tx`
    SELECT r.id, r.title, r.lot, r.due_date::text, r.status, r.opportunity_id, o.title AS opportunity,
      count(rs.id)::int AS suppliers,
      count(rs.id) FILTER (WHERE rs.status IN ('envoyee','relancee'))::int AS waiting,
      count(rs.id) FILTER (WHERE rs.status = 'repondu')::int AS answered,
      count(rs.id) FILTER (WHERE rs.status = 'decline')::int AS declined,
      coalesce(sum(rs.reminder_count), 0)::int AS reminders,
      (SELECT count(*) FROM supplier_quotes q WHERE q.rfq_id = r.id)::int AS quotes,
      string_agg(s.name, ', ' ORDER BY s.name) AS supplier_names
    FROM rfqs r
    JOIN opportunities o ON o.id = r.opportunity_id
    LEFT JOIN rfq_suppliers rs ON rs.rfq_id = r.id
    LEFT JOIN organizations s ON s.id = rs.supplier_org_id
    WHERE o.archived_at IS NULL
      AND ${f.supplier ? tx`EXISTS (SELECT 1 FROM rfq_suppliers x WHERE x.rfq_id = r.id AND x.supplier_org_id = ${f.supplier})` : tx`true`}
      AND ${f.q ? tx`(r.title ILIKE ${like(f.q)} OR o.title ILIKE ${like(f.q)} OR r.lot ILIKE ${like(f.q)})` : tx`true`}
    GROUP BY r.id, o.title
    ORDER BY (r.status = 'cloturee'), r.due_date NULLS LAST, r.created_at DESC
    LIMIT ${limit} OFFSET ${offset}`;
}

/** Devis fournisseurs : montant hors options (net de remise, HT), délais, garantie, conditions ; lien vers le comparatif. */
export function quoteRows(tx: Tx, f: PurchaseFilters, limit: number, offset = 0) {
  return tx`
    SELECT q.id, q.quote_ref, q.quote_date::text, q.validity_date::text, q.currency, q.incoterm, q.payment_terms, q.lead_time_days,
      q.warranty_months, q.training_included, q.transport_included, q.status, q.opportunity_id, o.title AS opportunity,
      r.title AS rfq, s.id AS supplier_id, s.name AS supplier,
      count(ql.id)::int AS line_count,
      coalesce(sum(ql.quantity * ql.unit_price * (1 - ql.discount_pct / 100)) FILTER (WHERE NOT ql.is_option), 0)::text AS amount_ht,
      coalesce(sum(ql.quantity * ql.unit_price * (1 - ql.discount_pct / 100)) FILTER (WHERE ql.is_option), 0)::text AS options_ht
    FROM supplier_quotes q
    JOIN opportunities o ON o.id = q.opportunity_id
    JOIN organizations s ON s.id = q.supplier_org_id
    LEFT JOIN rfqs r ON r.id = q.rfq_id
    LEFT JOIN quote_lines ql ON ql.quote_id = q.id
    WHERE o.archived_at IS NULL
      AND ${f.supplier ? tx`q.supplier_org_id = ${f.supplier}` : tx`true`}
      AND ${f.currency ? tx`q.currency = ${f.currency}` : tx`true`}
      AND ${f.q ? tx`(q.quote_ref ILIKE ${like(f.q)} OR s.name ILIKE ${like(f.q)} OR o.title ILIKE ${like(f.q)})` : tx`true`}
    GROUP BY q.id, o.title, r.title, s.id
    ORDER BY q.quote_date DESC NULLS LAST, q.created_at DESC
    LIMIT ${limit} OFFSET ${offset}`;
}

/** Listes des filtres : projets et fournisseurs présents dans les achats visibles. */
export async function purchaseFilterOptions(tx: Tx) {
  const projects = await tx<{ value: string; label: string }[]>`SELECT DISTINCT p.id::text AS value, p.code || ' — ' || p.title AS label
    FROM purchase_orders po JOIN projects p ON p.id = po.project_id ORDER BY 2 LIMIT 300`;
  const suppliers = await tx<{ value: string; label: string }[]>`SELECT id::text AS value, name AS label FROM organizations o
    WHERE EXISTS (SELECT 1 FROM purchase_orders po WHERE po.supplier_org_id = o.id) OR EXISTS (SELECT 1 FROM supplier_quotes q WHERE q.supplier_org_id = o.id)
       OR EXISTS (SELECT 1 FROM rfq_suppliers rs WHERE rs.supplier_org_id = o.id) ORDER BY name LIMIT 500`;
  const currencies = await tx<{ value: string; label: string }[]>`SELECT DISTINCT currency::text AS value, currency::text AS label FROM purchase_orders ORDER BY 1`;
  return { projects, suppliers, currencies };
}
