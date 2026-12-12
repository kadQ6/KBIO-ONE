import "server-only";
import type { ComparisonPick } from "@/lib/domain/tender";
import type { Tx } from "@/lib/db";
import { buildComparison, type Match, type Quote, type QuoteLine, type Requirement } from "@/lib/domain/comparison";
import type { FxRate } from "@/lib/domain/money";

/** Données du comparatif d'une opportunité (sous RLS). */
export async function loadComparisonData(tx: Tx, opportunityId: string) {
  const reqs = await tx<Requirement[]>`SELECT id, lot, line_no, reference, designation, quantity, unit FROM requirements
    WHERE opportunity_id = ${opportunityId} ORDER BY lot, line_no`;
  const quotes = await tx<(Quote & Record<string, unknown>)[]>`SELECT q.id, o.name AS supplier_name, q.currency, q.quote_date::text AS quote_date,
      q.quote_ref, q.validity_date::text AS validity_date, q.incoterm, q.payment_terms, q.lead_time_days, q.warranty_months,
      q.training_included, q.transport_included, q.after_sales, q.conformity_notes, q.status, q.document_id, q.version,
      q.conformity, q.performance_notes, q.customs_included, q.consumables_annual::float8 AS consumables_annual, q.maintenance_annual::float8 AS maintenance_annual
    FROM supplier_quotes q JOIN organizations o ON o.id = q.supplier_org_id
    WHERE q.opportunity_id = ${opportunityId} ORDER BY q.created_at`;
  const lines = await tx<(QuoteLine & Record<string, unknown>)[]>`SELECT l.* FROM quote_lines l JOIN supplier_quotes q ON q.id = l.quote_id
    WHERE q.opportunity_id = ${opportunityId} ORDER BY l.quote_id, l.line_no`;
  const matches = await tx<(Match & { id: string })[]>`SELECT m.id, m.requirement_id, m.quote_line_id, m.method, m.score::float AS score, m.validated
    FROM comparison_matches m JOIN requirements r ON r.id = m.requirement_id WHERE r.opportunity_id = ${opportunityId}`;
  const rates = await tx<FxRate[]>`SELECT base_currency, quote_currency, rate::text AS rate, rate_date::text AS rate_date, source FROM fx_rates ORDER BY rate_date DESC`;
  return { reqs, quotes, lines, matches, rates };
}

export type ComparisonData = Awaited<ReturnType<typeof loadComparisonData>>;

/** `today` : date du jour dans le fuseau de l'utilisateur (serverToday). */
export function compare(data: ComparisonData, target: string, today: string) {
  return buildComparison(data.reqs, data.quotes, data.lines, data.matches, target, data.rates, today);
}

/** Offre retenue par besoin (moins-disant validé du comparatif) pour la matrice de conformité. */
export function comparisonPicks(data: ComparisonData, target: string, today: string): Map<string, ComparisonPick> {
  const { rows } = compare(data, target, today);
  const out = new Map<string, ComparisonPick>();
  for (const row of rows) {
    const offers = Object.values(row.cells).filter((cells) => cells.some((c) => c.validated && !c.line.is_option)).length;
    if (!row.bestQuoteId) continue;
    const cell = row.cells[row.bestQuoteId]!.find((c) => c.validated && !c.line.is_option)!;
    const q = data.quotes.find((x) => x.id === row.bestQuoteId)!;
    const conf = (q as unknown as Record<string, unknown>).conformity as string | null;
    out.set(row.requirement.id, {
      supplier: q.supplier_name, designation: cell.line.designation,
      brand: ((cell.line as unknown as Record<string, unknown>).brand as string | null) ?? null, model: ((cell.line as unknown as Record<string, unknown>).model as string | null) ?? null,
      conformity: conf === "conforme" || conf === "partiel" || conf === "non_conforme" ? conf : null, offers,
    });
  }
  return out;
}
