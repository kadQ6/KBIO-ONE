import { lineSale, proposalTotals, type CostHeader, type CostLine } from "./costing";
import { currencyDecimals, D } from "./money";

/**
 * Offre client (2026-12-11) : vue destinée au client, sans prix d'achat, taux, marges ni aléas.
 * Chaque ligne porte son prix unitaire arrondi et son total = PU × quantité ; les coûts fixes et aléas sont regroupés
 * en « prestations associées » ; la somme affichée égale exactement le total de la version (règle de costing.ts).
 */
export interface ClientOfferLine { no: number; designation: string; quantity: string; unit: string | null; unitPrice: string; total: string }
export interface ClientOffer { lines: ClientOfferLine[]; services: string | null; total: string; currency: string }

export function clientOffer(h: CostHeader, lines: (CostLine & { line_no: number; designation: string; unit: string | null })[]): ClientOffer {
  const ccy = h.currency;
  const dp = currencyDecimals(ccy);
  const tot = proposalTotals(h, lines);
  const out = lines.map((l) => {
    const s = lineSale(l, ccy);
    return { no: l.line_no, designation: l.designation, quantity: D(l.quantity).toString(), unit: l.unit, unitPrice: s.unit.toFixed(dp), total: s.total.toFixed(dp) };
  });
  // Même règle que proposalTotals : le total du document est celui de la version
  return { lines: out, services: tot.services.isZero() ? null : tot.services.toFixed(dp), total: tot.totalPrice.toFixed(dp), currency: ccy };
}
