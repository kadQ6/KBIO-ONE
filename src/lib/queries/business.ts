import "server-only";
import type { Tx } from "@/lib/db";
import { buildComparison, type CmpLine, type CmpMatch, type CmpQuote, type CmpRequirement, type Comparison } from "@/lib/domain/business";

export interface ComparisonData {
  rfq: { id: string; title: string; lot: string | null; opportunity_id: string; opp_code: string; opp_title: string; currency: string };
  reqs: CmpRequirement[];
  quotes: (CmpQuote & Record<string, unknown>)[];
  lines: CmpLine[];
  matches: (CmpMatch & { id: string })[];
  cmp: Comparison;
}

/** Données du comparatif d'une consultation (sous RLS). Les devis écartés sont exclus. */
export async function loadComparison(tx: Tx, rfqId: string): Promise<ComparisonData | null> {
  const [rfq] = await tx`SELECT r.id, r.title, r.lot, r.opportunity_id, o.code AS opp_code, o.title AS opp_title, o.currency
                         FROM rfqs r JOIN opportunities o ON o.id = r.opportunity_id WHERE r.id = ${rfqId}`;
  if (!rfq) return null;
  const reqs = await tx`SELECT id, line_no, reference, designation, quantity::text, unit FROM requirements WHERE rfq_id = ${rfqId} ORDER BY line_no`;
  const quotes = await tx`SELECT q.id, s.name AS supplier, q.currency, q.fx_rate::text, q.fx_date, q.fx_source, q.freight_amount::text, q.customs_rate_pct::text,
                                 q.is_variant, q.variant_label, q.reference, q.valid_until, q.incoterm, q.payment_terms, q.delivery_weeks::text,
                                 q.warranty_months, q.training_included, q.after_sales, q.conformity, q.status, q.source_kind, q.document_id
                          FROM supplier_quotes q JOIN organizations s ON s.id = q.supplier_org_id
                          WHERE q.rfq_id = ${rfqId} AND q.status <> 'ecarte' ORDER BY s.name, q.created_at`;
  const lines = await tx`SELECT l.id, l.quote_id, l.line_no, l.reference, l.designation, l.quantity::text, l.unit, l.unit_price::text,
                                l.discount_pct::text, l.tax_rate_pct::text, l.is_option, l.is_accessory, l.source_row, l.source_page, l.confidence::text
                         FROM quote_lines l JOIN supplier_quotes q ON q.id = l.quote_id WHERE q.rfq_id = ${rfqId} AND q.status <> 'ecarte' ORDER BY l.line_no`;
  const matches = await tx`SELECT m.id, m.requirement_id, m.quote_line_id, m.status, m.method, m.confidence::text
                           FROM comparison_matches m JOIN requirements r ON r.id = m.requirement_id WHERE r.rfq_id = ${rfqId}`;
  const R = reqs as unknown as CmpRequirement[], Q = quotes as unknown as ComparisonData["quotes"], L = lines as unknown as CmpLine[], M = matches as unknown as ComparisonData["matches"];
  return { rfq: rfq as unknown as ComparisonData["rfq"], reqs: R, quotes: Q, lines: L, matches: M, cmp: buildComparison(R, Q, L, M) };
}
