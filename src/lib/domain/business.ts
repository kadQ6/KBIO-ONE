/**
 * Domaine Business : workflow des opportunités, calculs de devis / offres (décimaux exacts),
 * rapprochement besoins ↔ lignes de devis et comparatif. Fonctions pures, testées.
 */
import Decimal from "decimal.js";
import type { OppStage } from "./enums";

// ---------------------------------------------------------------------------
// Workflow (miroir de app.opp_transition_ok / app.opp_reason_required)
// ---------------------------------------------------------------------------
export const OPP_TRANSITIONS: Record<OppStage, OppStage[]> = {
  detecte: ["qualifie", "abandonne"],
  qualifie: ["go_nogo", "abandonne"],
  go_nogo: ["consultation", "chiffrage", "abandonne"],
  consultation: ["chiffrage", "abandonne"],
  chiffrage: ["consultation", "offre_envoyee", "abandonne"],
  offre_envoyee: ["negociation", "gagne", "perdu", "abandonne"],
  negociation: ["offre_envoyee", "gagne", "perdu", "abandonne"],
  gagne: [],
  perdu: [],
  abandonne: [],
};

export const OPEN_STAGES: OppStage[] = ["detecte", "qualifie", "go_nogo", "consultation", "chiffrage", "offre_envoyee", "negociation"];

export function canMoveStage(from: OppStage, to: OppStage): boolean {
  return from === to || OPP_TRANSITIONS[from].includes(to);
}

export function stageReasonRequired(from: OppStage, to: OppStage): boolean {
  return from !== to && (from === "go_nogo" || to === "perdu" || to === "abandonne");
}

// ---------------------------------------------------------------------------
// Calculs
// ---------------------------------------------------------------------------
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Num = string | number | Decimal;
const D = (v: Num | null | undefined) => new Decimal(v ?? 0);
export const money = (v: Decimal) => v.toDecimalPlaces(2).toFixed(2);

export interface QuoteLineInput {
  quantity: Num; unit_price: Num; discount_pct?: Num | null; tax_rate_pct?: Num | null; is_option?: boolean;
}

/** Montant HT net d'une ligne : qté × PU × (1 − remise). */
export function lineNet(l: QuoteLineInput): Decimal {
  return D(l.quantity).mul(D(l.unit_price)).mul(new Decimal(1).minus(D(l.discount_pct).div(100)));
}

export function lineTax(l: QuoteLineInput): Decimal {
  return lineNet(l).mul(D(l.tax_rate_pct).div(100));
}

export interface QuoteTotals {
  /** Hors options, devise du devis */
  net: string; tax: string; gross: string; options: string;
  /** Converti dans la devise de référence (opportunité) */
  netRef: string; freightRef: string; customsRef: string;
  /** Coût rendu = HT converti + fret + droits (sur HT converti) */
  landedRef: string;
}

/**
 * Totaux d'un devis. Les options sont exclues du total et présentées à part (différence de périmètre).
 * Le taux `fx_rate` convertit 1 unité de devise du devis en devise de référence ; aucune addition sans conversion.
 */
export function quoteTotals(lines: QuoteLineInput[], q: { fx_rate: Num; freight_amount?: Num | null; customs_rate_pct?: Num | null }): QuoteTotals {
  let net = new Decimal(0), tax = new Decimal(0), options = new Decimal(0);
  for (const l of lines) {
    if (l.is_option) { options = options.plus(lineNet(l)); continue; }
    net = net.plus(lineNet(l));
    tax = tax.plus(lineTax(l));
  }
  const fx = D(q.fx_rate);
  const netRef = net.mul(fx);
  const freightRef = D(q.freight_amount).mul(fx);
  const customsRef = netRef.mul(D(q.customs_rate_pct).div(100));
  return {
    net: money(net), tax: money(tax), gross: money(net.plus(tax)), options: money(options),
    netRef: money(netRef), freightRef: money(freightRef), customsRef: money(customsRef),
    landedRef: money(netRef.plus(freightRef).plus(customsRef)),
  };
}

export interface CostLineInput { quantity: Num; unit_cost: Num; fx_rate: Num; margin_pct: Num }

/** Même formule que app.proposal_totals (SQL) : arrondi au centime sur les totaux uniquement. */
export function proposalTotals(lines: CostLineInput[]): { cost: string; sale: string; margin: string; marginRate: string | null } {
  let cost = new Decimal(0), sale = new Decimal(0);
  for (const l of lines) {
    const c = D(l.quantity).mul(D(l.unit_cost)).mul(D(l.fx_rate));
    cost = cost.plus(c);
    sale = sale.plus(c.mul(new Decimal(1).plus(D(l.margin_pct).div(100))));
  }
  const costR = cost.toDecimalPlaces(2), saleR = sale.toDecimalPlaces(2);
  const margin = saleR.minus(costR);
  return {
    cost: costR.toFixed(2), sale: saleR.toFixed(2), margin: margin.toFixed(2),
    // Taux de marge = marge / produit net (vente), si non nul
    marginRate: saleR.isZero() ? null : margin.div(saleR).mul(100).toDecimalPlaces(1).toFixed(1),
  };
}

export function costLineAmounts(l: CostLineInput): { cost: string; sale: string } {
  const c = D(l.quantity).mul(D(l.unit_cost)).mul(D(l.fx_rate));
  return { cost: money(c), sale: money(c.mul(new Decimal(1).plus(D(l.margin_pct).div(100)))) };
}

// ---------------------------------------------------------------------------
// Rapprochement besoins ↔ lignes de devis
// ---------------------------------------------------------------------------
export function normRef(v: string | null | undefined): string {
  return (v ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const STOP = new Set(["de", "du", "des", "la", "le", "les", "et", "a", "au", "aux", "en", "pour", "avec", "sans", "un", "une", "the", "of", "and", "for", "with"]);
export function tokens(v: string | null | undefined): Set<string> {
  return new Set(
    (v ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
      .split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !STOP.has(t))
      .map((t) => (t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t)),
  );
}

/** Similarité de Dice sur les tokens (0–1). */
export function similarity(a: string | null | undefined, b: string | null | undefined): number {
  const A = tokens(a), B = tokens(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return (2 * inter) / (A.size + B.size);
}

export interface Req { id: string; reference: string | null; designation: string }
export interface QLine { id: string; quote_id: string; reference: string | null; designation: string; is_option?: boolean; is_accessory?: boolean }
export interface MatchProposal { requirement_id: string; quote_line_id: string; method: "reference" | "suggestion"; confidence: number }

export const SUGGESTION_THRESHOLD = 0.35;

/**
 * Propose des rapprochements : d'abord par référence normalisée (confiance 1), puis par similarité de
 * désignation (≥ seuil). Une ligne n'est proposée qu'une fois ; par devis, un besoin reçoit au plus
 * une proposition par méthode « suggestion ». Les lignes déjà rattachées sont ignorées.
 * Toutes les propositions restent soumises à validation humaine.
 */
export function proposeMatches(reqs: Req[], lines: QLine[], alreadyMatched: Set<string> = new Set()): MatchProposal[] {
  const out: MatchProposal[] = [];
  const used = new Set(alreadyMatched);
  const byRef = new Map<string, Req[]>();
  for (const r of reqs) {
    const k = normRef(r.reference);
    if (k) byRef.set(k, [...(byRef.get(k) ?? []), r]);
  }
  for (const l of lines) {
    if (used.has(l.id)) continue;
    const k = normRef(l.reference);
    const cands = k ? byRef.get(k) : undefined;
    if (cands && cands.length === 1) {
      out.push({ requirement_id: cands[0]!.id, quote_line_id: l.id, method: "reference", confidence: 1 });
      used.add(l.id);
    }
  }
  const taken = new Set(out.map((m) => `${m.requirement_id}|${lines.find((l) => l.id === m.quote_line_id)!.quote_id}`));
  const scored: { r: Req; l: QLine; s: number }[] = [];
  for (const l of lines) {
    if (used.has(l.id) || l.is_option) continue;
    for (const r of reqs) {
      const s = similarity(r.designation, l.designation);
      if (s >= SUGGESTION_THRESHOLD) scored.push({ r, l, s });
    }
  }
  scored.sort((a, b) => b.s - a.s);
  for (const { r, l, s } of scored) {
    const key = `${r.id}|${l.quote_id}`;
    if (used.has(l.id) || taken.has(key)) continue;
    out.push({ requirement_id: r.id, quote_line_id: l.id, method: "suggestion", confidence: Math.round(s * 100) / 100 });
    used.add(l.id);
    taken.add(key);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Comparatif
// ---------------------------------------------------------------------------
export interface CmpRequirement { id: string; line_no: number; reference: string | null; designation: string; quantity: string; unit: string | null }
export interface CmpQuote { id: string; supplier: string; currency: string; fx_rate: string; freight_amount: string; customs_rate_pct: string; is_variant: boolean; variant_label: string | null }
export interface CmpLine extends QuoteLineInput { id: string; quote_id: string; line_no: number; reference: string | null; designation: string; quantity: string; unit: string | null; is_option: boolean; is_accessory: boolean }
export interface CmpMatch { requirement_id: string; quote_line_id: string; status: "propose" | "valide" | "rejete"; method: string; confidence: string | null }

export type CellFlag = "missing" | "qtyDiff" | "duplicate" | "proposed";
export interface Cell { lines: CmpLine[]; netRef: string | null; unitRef: string | null; flags: CellFlag[]; best: boolean }

export interface Comparison {
  rows: { req: CmpRequirement; cells: Record<string, Cell> }[];
  /** Lignes non rattachées par devis : options, accessoires, différences de périmètre */
  unmatched: Record<string, CmpLine[]>;
  totals: Record<string, QuoteTotals & { coverage: number; missing: number }>;
}

/**
 * Construit le comparatif ligne par ligne. Seuls les rapprochements non rejetés sont pris en compte ;
 * les rapprochements proposés (non validés) sont signalés.
 */
export function buildComparison(reqs: CmpRequirement[], quotes: CmpQuote[], lines: CmpLine[], matches: CmpMatch[]): Comparison {
  const active = matches.filter((m) => m.status !== "rejete");
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const matchedLine = new Set(active.map((m) => m.quote_line_id));
  const rows = reqs.map((req) => {
    const cells: Record<string, Cell> = {};
    for (const q of quotes) {
      const ms = active.filter((m) => m.requirement_id === req.id && lineById.get(m.quote_line_id)?.quote_id === q.id);
      const ls = ms.map((m) => lineById.get(m.quote_line_id)!).filter(Boolean);
      const flags: CellFlag[] = [];
      if (ls.length === 0) flags.push("missing");
      if (ls.length > 1) flags.push("duplicate");
      if (ms.some((m) => m.status === "propose")) flags.push("proposed");
      const qty = ls.reduce((s, l) => s.plus(D(l.quantity)), new Decimal(0));
      if (ls.length > 0 && !qty.eq(D(req.quantity))) flags.push("qtyDiff");
      const net = ls.reduce((s, l) => s.plus(lineNet(l)), new Decimal(0)).mul(D(q.fx_rate));
      cells[q.id] = {
        lines: ls, flags, best: false,
        netRef: ls.length ? money(net) : null,
        unitRef: ls.length && !qty.isZero() ? net.div(qty).toDecimalPlaces(2).toFixed(2) : null,
      };
    }
    // Meilleur prix unitaire (devis couvrant le besoin, sans écart de quantité ni doublon)
    const eligible = quotes.map((q) => cells[q.id]!).filter((c) => c.unitRef !== null && !c.flags.includes("qtyDiff") && !c.flags.includes("duplicate"));
    if (eligible.length > 1) {
      const min = Decimal.min(...eligible.map((c) => D(c.unitRef!)));
      for (const c of eligible) if (D(c.unitRef!).eq(min)) c.best = true;
    }
    return { req, cells };
  });
  const unmatched: Record<string, CmpLine[]> = {};
  const totals: Comparison["totals"] = {};
  for (const q of quotes) {
    const ql = lines.filter((l) => l.quote_id === q.id);
    unmatched[q.id] = ql.filter((l) => !matchedLine.has(l.id));
    const missing = rows.filter((r) => r.cells[q.id]!.flags.includes("missing")).length;
    totals[q.id] = {
      ...quoteTotals(ql, q),
      missing,
      coverage: reqs.length ? Math.round(((reqs.length - missing) / reqs.length) * 100) : 0,
    };
  }
  return { rows, unmatched, totals };
}

/**
 * Brouillon de négociation (texte, jamais envoyé automatiquement) : écarts de périmètre,
 * lignes manquantes, prix supérieurs au mieux-disant.
 */
export function negotiationDraft(cmp: Comparison, quote: CmpQuote, refCurrency: string, opts: { opportunity: string; consultation: string }): string {
  const out: string[] = [];
  out.push(`Objet : ${opts.opportunity} — ${opts.consultation} — demande de révision de votre offre`, "");
  out.push("Bonjour,", "", "Nous avons bien reçu votre offre et vous en remercions. Avant arbitrage, pourriez-vous revoir les points suivants :", "");
  const missing = cmp.rows.filter((r) => r.cells[quote.id]!.flags.includes("missing"));
  if (missing.length) {
    out.push("Lignes non chiffrées :");
    for (const r of missing) out.push(`- ${r.req.line_no}. ${r.req.designation}${r.req.reference ? ` (réf. ${r.req.reference})` : ""} — qté ${r.req.quantity}`);
    out.push("");
  }
  const qty = cmp.rows.filter((r) => r.cells[quote.id]!.flags.includes("qtyDiff"));
  if (qty.length) {
    out.push("Quantités à confirmer :");
    for (const r of qty) {
      const q = r.cells[quote.id]!.lines.reduce((s, l) => s.plus(D(l.quantity)), new Decimal(0));
      out.push(`- ${r.req.line_no}. ${r.req.designation} : demandé ${r.req.quantity}, chiffré ${q.toString()}`);
    }
    out.push("");
  }
  const higher = cmp.rows.filter((r) => {
    const c = r.cells[quote.id]!;
    return c.unitRef !== null && !c.best && Object.values(r.cells).some((o) => o.best);
  });
  if (higher.length) {
    out.push(`Prix à revoir (comparaison en ${refCurrency}, hors taxes) :`);
    for (const r of higher) {
      const best = Object.values(r.cells).find((o) => o.best)!;
      const gap = D(r.cells[quote.id]!.unitRef!).div(D(best.unitRef!)).minus(1).mul(100).toDecimalPlaces(0);
      out.push(`- ${r.req.line_no}. ${r.req.designation} : écart de +${gap.toString()} % par rapport à la meilleure offre reçue`);
    }
    out.push("");
  }
  const extra = cmp.unmatched[quote.id] ?? [];
  if (extra.length) {
    out.push("Éléments hors périmètre demandé (à confirmer ou retirer) :");
    for (const l of extra) out.push(`- ${l.designation}${l.is_option ? " (option)" : l.is_accessory ? " (accessoire)" : ""}`);
    out.push("");
  }
  if (out.length <= 6) out.push("- Aucun écart identifié ; merci de confirmer vos meilleures conditions (prix, délai, garantie).", "");
  out.push("Merci de préciser également délai de livraison, garantie, formation, SAV, Incoterm et conditions de paiement.", "", "Cordialement,");
  return out.join("\n");
}
