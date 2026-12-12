/**
 * Chiffrage d'une offre (déterministe).
 * Coût rendu unitaire = PU achat × taux × (1 + fret% + douane%)
 * Prix unitaire = coût rendu / (1 − marge%)   (marge exprimée sur le prix de vente)
 * Coûts fixes (mobilisation, personnel, autres) + provision risque (% des coûts) sont ajoutés au coût et au prix sans marge.
 * Arrondis (règle unique, 2026-12-12) : prix unitaire de vente arrondi à la devise ; total de ligne = PU arrondi × quantité,
 * arrondi ; prestations (fixes + aléas) arrondies une fois ; prix total = Σ lignes + prestations. Ce que voit le client
 * (PU × quantité, somme des lignes) se vérifie donc exactement, et le prix total validé est celui du document.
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

/** Prix de vente d'une ligne tel qu'il figure sur l'offre : PU arrondi et total = PU arrondi × quantité, arrondi. */
export function lineSale(l: CostLine, currency: string) {
  const unit = roundMoney(lineCosting(l).priceUnit, currency);
  return { unit, total: roundMoney(unit.mul(D(l.quantity)), currency) };
}

export function proposalTotals(h: CostHeader, lines: CostLine[]) {
  let linesCost = D(0), linesPrice = D(0);
  for (const l of lines) {
    linesCost = linesCost.plus(lineCosting(l).cost);
    linesPrice = linesPrice.plus(lineSale(l, h.currency).total);
  }
  const fixed = D(h.mobilisation_cost).plus(h.personnel_cost).plus(h.other_cost);
  const risk = linesCost.plus(fixed).mul(D(h.risk_pct).div(100));
  const services = roundMoney(fixed.plus(risk), h.currency);
  const totalCost = roundMoney(linesCost.plus(fixed).plus(risk), h.currency);
  const totalPrice = linesPrice.plus(services);
  const margin = totalPrice.minus(totalCost);
  const marginRate: Decimal | null = totalPrice.isZero() ? null : margin.div(totalPrice);
  return { linesCost, linesPrice, fixed, risk, services, totalCost, totalPrice, margin, marginRate };
}
