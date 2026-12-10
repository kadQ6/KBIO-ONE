import "server-only";
import type { Tx } from "@/lib/db";

type R = Record<string, unknown>;
export interface OrgScope { business: boolean; projects: boolean; finance: boolean; purchases: boolean; biomedical: boolean; hr: boolean }

/**
 * Fiche organisation 360° : toutes les lignes liées visibles par l'utilisateur (la RLS filtre chaque table).
 * Une rubrique n'est chargée que si le rôle a la capacité correspondante ; listes bornées (LIMIT) pour rester rapides.
 */
export async function loadOrganization(tx: Tx, id: string, s: OrgScope) {
  const [org] = await tx`SELECT * FROM organizations WHERE id = ${id}`;
  if (!org) return null;
  const none = Promise.resolve([] as R[]);
  const [contacts, sites, opportunities, tenders, projects, contracts, invoices, orders, quotes, equipment, people, inbox] = await Promise.all([
    tx`SELECT id, first_name, last_name, job_title, email, phone, roles, archived_at FROM contacts
      WHERE organization_id = ${id} ORDER BY archived_at NULLS FIRST, last_name, first_name LIMIT 200`,
    tx`SELECT s.id, s.name, s.city, s.country, s.archived_at,
        (SELECT count(*)::int FROM equipment e WHERE e.site_id = s.id AND e.archived_at IS NULL) AS equipment_count
      FROM sites s WHERE s.organization_id = ${id} ORDER BY s.archived_at NULLS FIRST, s.name LIMIT 200`,
    s.business ? tx`SELECT o.id, o.title, o.stage::text AS stage, o.currency, o.estimated_amount::text AS estimated_amount, o.probability,
        o.deadline::text AS deadline, o.next_action, o.next_action_date::text AS next_action_date, u.full_name AS owner
      FROM opportunities o LEFT JOIN users u ON u.id = o.owner_id
      WHERE o.client_org_id = ${id} AND o.archived_at IS NULL ORDER BY o.updated_at DESC LIMIT 200` : none,
    s.business ? tx`SELECT id, reference, title, status, deadline FROM tenders WHERE buyer_org_id = ${id} AND archived_at IS NULL
      ORDER BY deadline DESC NULLS LAST LIMIT 50` : none,
    s.projects ? tx`SELECT id, code, title, status::text AS status, start_date::text AS start_date, end_date::text AS end_date
      FROM projects WHERE client_org_id = ${id} AND archived_at IS NULL ORDER BY start_date DESC NULLS LAST LIMIT 200` : none,
    s.projects ? tx`SELECT c.id, c.kind, c.reference, c.title, c.signed_on::text AS signed_on, c.currency, c.amount_ht::text AS amount_ht,
        c.project_id, p.code AS project_code
      FROM contracts c JOIN projects p ON p.id = c.project_id WHERE c.client_org_id = ${id} ORDER BY c.signed_on DESC NULLS LAST LIMIT 100` : none,
    // Pièces validées : reste dû = TTC − paiements affectés − avoirs validés (comme la synthèse finances)
    s.finance ? tx`SELECT i.id, i.direction, i.number, i.issue_date::text AS issue_date, i.due_date::text AS due_date, i.currency,
        i.amount_ttc::text AS amount_ttc, i.project_id,
        (i.amount_ttc - coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)
          - coalesce((SELECT sum(amount_ttc) FROM invoices c WHERE c.credited_invoice_id = i.id AND c.status = 'validee'), 0))::text AS open
      FROM invoices i WHERE i.org_id = ${id} AND i.kind = 'facture' AND i.status = 'validee'
      ORDER BY i.issue_date DESC NULLS LAST LIMIT 500` : none,
    s.purchases ? tx`SELECT po.id, po.reference, po.status, po.ordered_on::text AS ordered_on, po.currency, po.project_id, p.code AS project_code,
        (SELECT coalesce(sum(l.quantity * l.unit_price), 0) FROM po_lines l WHERE l.po_id = po.id)::text AS amount_ht
      FROM purchase_orders po JOIN projects p ON p.id = po.project_id WHERE po.supplier_org_id = ${id}
      ORDER BY po.ordered_on DESC NULLS LAST, po.created_at DESC LIMIT 200` : none,
    s.business ? tx`SELECT q.id, q.quote_ref, q.quote_date::text AS quote_date, q.currency, q.status, q.opportunity_id, o.title AS opportunity_title
      FROM supplier_quotes q LEFT JOIN opportunities o ON o.id = q.opportunity_id WHERE q.supplier_org_id = ${id}
      ORDER BY q.quote_date DESC NULLS LAST LIMIT 100` : none,
    s.biomedical ? tx`SELECT id, code, designation, status, criticality FROM equipment WHERE organization_id = ${id} AND archived_at IS NULL
      ORDER BY code LIMIT 101` : none,
    s.hr ? tx`SELECT id, full_name, job_title FROM hr_people WHERE employer_org_id = ${id} AND archived_at IS NULL ORDER BY full_name LIMIT 100` : none,
    tx`SELECT count(*)::int AS n FROM inbox_items WHERE organization_id = ${id}`,
  ]);
  return { org, contacts, sites, opportunities, tenders, projects, contracts, invoices, orders, quotes, equipment, people, inboxCount: Number(inbox[0]?.n ?? 0) };
}
