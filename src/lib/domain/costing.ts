/**
 * Chiffrage d'une offre (déterministe).
 * Coût rendu unitaire = PU achat × taux × (1 + fret% + douane%)
 * Prix unitaire = coût rendu / (1 − marge%)   (marge exprimée sur le prix de vente)
 * Coûts fixes (mobilisation, personnel, autres) + provision risque (% des coûts) sont ajoutés au coût et au prix sans marge.
 */
import { D, Decimal, roundMoney } from "./money";

export interface CostLine { quantity: string | number; unit_purchase: string | number; fx_rate: string | number; freight_pct: string | number; customs_pct: string | number; margin_pct: string | number }
export interface CostHeader { currency: string; mobilisation_cost: string | number; personnel_cost: string | number; other_cost: string | number; risk_pct: string | number }

export function lineCosting(l: CostLine) {
  const purchase = D(l.unit_purchase).mul(l.fx_rate);
  const landedUnit = purchase.mul(D(1).plus(D(l.freight_pct).div(100)).plus(D(l.customs_pct).div(100)));
  const m = D(l.margin_pct).div(100);
  if (m.gte(1)) throw new Error("Marge ≥ 100 %");
  const priceUnit = landedUnit.div(D(1).minus(m));
  const qty = D(l.quantity);
  return { landedUnit, priceUnit, cost: landedUnit.mul(qty), price: priceUnit.mul(qty) };
}

export function proposalTotals(h: CostHeader, lines: CostLine[]) {
  let linesCost = D(0), linesPrice = D(0);
  for (const l of lines) {
    const c = lineCosting(l);
    linesCost = linesCost.plus(c.cost);
    linesPrice = linesPrice.plus(c.price);
  }
  const fixed = D(h.mobilisation_cost).plus(h.personnel_cost).plus(h.other_cost);
  const risk = linesCost.plus(fixed).mul(D(h.risk_pct).div(100));
  const totalCost = roundMoney(linesCost.plus(fixed).plus(risk), h.currency);
  const totalPrice = roundMoney(linesPrice.plus(fixed).plus(risk), h.currency);
  const margin = totalPrice.minus(totalCost);
  const marginRate: Decimal | null = totalPrice.isZero() ? null : margin.div(totalPrice);
  return { linesCost, linesPrice, fixed, risk, totalCost, totalPrice, margin, marginRate };
}
