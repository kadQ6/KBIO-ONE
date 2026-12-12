import "server-only";
import type { ComparisonPick } from "@/lib/domain/tender";
import type { Tx } from "@/lib/db";
import { buildComparison, type Match, type Quote, type QuoteLine, type Requirement } from "@/lib/domain/comparison";
import type { FxRate } from "@/lib/domain/money";

/** Données du comparatif d'une opportunité (sous RLS). */
export async function loadComparisonData(tx: Tx, opportunityId: string) {
  const reqs = await tx<(Requirement & { selected_quote_id: string | null })[]>`SELECT id, lot, line_no, reference, designation, quantity, unit, selected_quote_id FROM requirements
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

/**
 * Offre par besoin pour la matrice de conformité (audit 2026-12) : le fournisseur RETENU est une décision explicite
 * (requirements.selected_quote_id, migration 0050) ; à défaut, le moins-disant est seulement indiqué, jamais appliqué.
 * Le moins-disant ne considère que les devis validés (un brouillon n'est jamais « meilleur prix » de la matrice).
 */
export function comparisonPicks(data: ComparisonData, target: string, today: string): Map<string, ComparisonPick> {
  const validQuotes = data.quotes.filter((q) => (q as unknown as Record<string, unknown>).status === "valide");
  const validIds = new Set(validQuotes.map((q) => q.id));
  const { rows } = buildComparison(data.reqs, validQuotes, data.lines.filter((l) => validIds.has(l.quote_id)), data.matches, target, data.rates, today);
  const out = new Map<string, ComparisonPick>();
  const lineOf = (reqId: string, quoteId: string) => rows.find((r) => r.requirement.id === reqId)?.cells[quoteId]?.find((c) => c.validated && !c.line.is_option) ?? null;
  for (const row of rows) {
    const offers = Object.values(row.cells).filter((cells) => cells.some((c) => c.validated && !c.line.is_option)).length;
    const cheapest = row.bestQuoteId ? validQuotes.find((x) => x.id === row.bestQuoteId)! : null;
    const selectedId = data.reqs.find((r) => r.id === row.requirement.id)?.selected_quote_id ?? null;
    // Décision devenue caduque (devis repassé en brouillon, rapprochement retiré) : signalée, non appliquée
    const selectedCell = selectedId && validIds.has(selectedId) ? lineOf(row.requirement.id, selectedId) : null;
    const chosen = selectedCell ? validQuotes.find((x) => x.id === selectedId)! : cheapest;
    const cell = selectedCell ?? (cheapest ? lineOf(row.requirement.id, cheapest.id) : null);
    if (!chosen || !cell) {
      if (selectedId) out.set(row.requirement.id, { supplier: data.quotes.find((x) => x.id === selectedId)?.supplier_name ?? "", designation: "", brand: null, model: null,
        conformity: null, offers, basis: "retenu_caduc", cheapestSupplier: cheapest?.supplier_name ?? null });
      continue;
    }
    const conf = (chosen as unknown as Record<string, unknown>).conformity as string | null;
    const line = cell.line as unknown as Record<string, unknown>;
    out.set(row.requirement.id, {
      supplier: chosen.supplier_name, designation: cell.line.designation,
      brand: (line.brand as string | null) ?? null, model: (line.model as string | null) ?? null,
      conformity: conf === "conforme" || conf === "partiel" || conf === "non_conforme" ? conf : null, offers,
      basis: selectedCell ? "retenu" : selectedId ? "retenu_caduc" : "moins_disant",
      cheapestSupplier: cheapest?.supplier_name ?? null,
    });
  }
  return out;
}
