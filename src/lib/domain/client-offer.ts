import { proposalTotals, lineCosting, type CostHeader, type CostLine } from "./costing";
import { currencyDecimals, D, roundMoney } from "./money";

/**
 * Offre client (2026-12-11) : vue destinée au client, sans prix d'achat, taux, marges ni aléas.
 * Chaque ligne porte son prix unitaire et son total arrondis ; les coûts fixes et aléas sont regroupés
 * en « prestations associées » de sorte que la somme affichée égale exactement le total de la version.
 */
export interface ClientOfferLine { no: number; designation: string; quantity: string; unit: string | null; unitPrice: string; total: string }
export interface ClientOffer { lines: ClientOfferLine[]; services: string | null; total: string; currency: string }

export function clientOffer(h: CostHeader, lines: (CostLine & { line_no: number; designation: string; unit: string | null })[]): ClientOffer {
  const ccy = h.currency;
  const dp = currencyDecimals(ccy);
  const tot = proposalTotals(h, lines);
  let sum = D(0);
  const out = lines.map((l) => {
    const c = lineCosting(l);
    const total = roundMoney(c.price, ccy);
    sum = sum.plus(total);
    return { no: l.line_no, designation: l.designation, quantity: D(l.quantity).toString(), unit: l.unit, unitPrice: roundMoney(c.priceUnit, ccy).toFixed(dp), total: total.toFixed(dp) };
  });
  const services = tot.totalPrice.minus(sum);
  return { lines: out, services: services.isZero() ? null : services.toFixed(dp), total: tot.totalPrice.toFixed(dp), currency: ccy };
}
