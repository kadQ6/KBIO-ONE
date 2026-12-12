import { D, currencyDecimals, type Decimal } from "./money";
import { OPEN_STAGES, type OpportunityStage } from "./business";

/**
 * Fiche organisation 360° (2026-12-10) : agrégats purs, calculés à partir des lignes déjà filtrées par la RLS.
 * Montants en décimal, regroupés par devise (jamais additionnés entre devises).
 */

export type ByCurrency = { currency: string; amount: string }[];

function sumBy<T>(rows: T[], ccy: (r: T) => string | null, amount: (r: T) => string | null): ByCurrency {
  const m = new Map<string, Decimal>();
  for (const r of rows) {
    const c = ccy(r), a = amount(r);
    if (!c || a == null) continue;
    m.set(c, (m.get(c) ?? D(0)).plus(a));
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, v]) => ({ currency, amount: v.toFixed(currencyDecimals(currency)) }));
}

export interface OrgOpportunity { stage: OpportunityStage; currency: string | null; estimated_amount: string | null; probability: number | null }

/** Opportunités : ouvertes, gagnées, perdues/abandonnées ; pipeline pondéré (montant × probabilité) des ouvertes. */
export function opportunitySummary(rows: OrgOpportunity[]) {
  const open = rows.filter((r) => OPEN_STAGES.includes(r.stage));
  return {
    open: open.length,
    won: rows.filter((r) => r.stage === "gagne").length,
    lost: rows.filter((r) => r.stage === "perdu" || r.stage === "abandonne").length,
    weighted: sumBy(open, (r) => r.currency, (r) => (r.estimated_amount == null ? null : D(r.estimated_amount).mul(r.probability ?? 0).div(100).toString())),
  };
}

export interface OrgInvoice { direction: "client" | "fournisseur"; currency: string; open: string; due_date: string | null }

/** Pièces ouvertes (reste dû > 0) : à encaisser (client) et à payer (fournisseur), dont échues à la date du jour. */
export function invoiceSummary(rows: OrgInvoice[], today: string) {
  const pending = rows.filter((r) => D(r.open).gt(0));
  const late = (r: OrgInvoice) => r.due_date != null && r.due_date < today;
  const side = (dir: OrgInvoice["direction"]) => {
    const s = pending.filter((r) => r.direction === dir);
    return { count: s.length, total: sumBy(s, (r) => r.currency, (r) => r.open), late: s.filter(late).length, lateTotal: sumBy(s.filter(late), (r) => r.currency, (r) => r.open) };
  };
  return { receivable: side("client"), payable: side("fournisseur") };
}

export { sumBy as sumByCurrency };
