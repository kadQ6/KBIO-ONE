/**
 * Comparateur de devis : calculs déterministes, rapprochement par référence puis suggestions
 * sémantiques simples (similarité de mots) à valider par un humain.
 */
import { D, Decimal, findRate, type FxRate } from "./money";

export interface Requirement { id: string; lot: string; line_no: number; reference: string | null; designation: string; quantity: string | number; unit: string }
export interface QuoteLine {
  id: string; quote_id: string; line_no: number; reference: string | null; designation: string; quantity: string | number;
  unit: string | null; unit_price: string | number; discount_pct: string | number; tax_pct: string | number; is_option: boolean; is_accessory: boolean;
}
export interface Quote { id: string; supplier_name: string; currency: string; quote_date: string | null }
export interface Match { requirement_id: string; quote_line_id: string; method: "reference" | "manuel" | "suggestion"; score: number | null; validated: boolean }

export function normalizeRef(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const n = ref.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return n.length >= 2 ? n : null;
}

const STOP = new Set(["de", "du", "des", "la", "le", "les", "et", "a", "au", "pour", "avec", "en", "un", "une", "the", "of", "and", "for", "with"]);
export function tokens(s: string): Set<string> {
  return new Set(
    s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)),
  );
}
/** Similarité de Jaccard sur les mots (0–1). */
export function similarity(a: string, b: string): number {
  const ta = tokens(a), tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Montant HT net d'une ligne = quantité × PU × (1 − remise). */
export function lineNet(l: Pick<QuoteLine, "quantity" | "unit_price" | "discount_pct">): Decimal {
  return D(l.quantity).mul(l.unit_price).mul(D(1).minus(D(l.discount_pct).div(100)));
}
export function lineTax(l: Pick<QuoteLine, "quantity" | "unit_price" | "discount_pct" | "tax_pct">): Decimal {
  return lineNet(l).mul(D(l.tax_pct).div(100));
}

/**
 * Propose des rapprochements pour les lignes non rapprochées :
 * 1) référence normalisée identique → méthode « reference » (validée d'office, score 1) ;
 * 2) sinon meilleure similarité de désignation ≥ seuil → « suggestion » (à valider).
 */
export function proposeMatches(reqs: Requirement[], lines: QuoteLine[], existing: Match[], threshold = 0.35): Match[] {
  const taken = new Set(existing.map((m) => m.quote_line_id));
  const out: Match[] = [];
  const byRef = new Map<string, Requirement[]>();
  for (const r of reqs) {
    const n = normalizeRef(r.reference);
    if (n) byRef.set(n, [...(byRef.get(n) ?? []), r]);
  }
  for (const l of lines) {
    if (taken.has(l.id)) continue;
    const n = normalizeRef(l.reference);
    const refHit = n ? byRef.get(n) : undefined;
    if (refHit && refHit.length === 1) {
      out.push({ requirement_id: refHit[0]!.id, quote_line_id: l.id, method: "reference", score: 1, validated: true });
      continue;
    }
    let best: { r: Requirement; s: number } | null = null;
    for (const r of reqs) {
      const s = similarity(r.designation, l.designation);
      if (s >= threshold && (!best || s > best.s)) best = { r, s };
    }
    if (best) out.push({ requirement_id: best.r.id, quote_line_id: l.id, method: "suggestion", score: Math.round(best.s * 1000) / 1000, validated: false });
  }
  return out;
}

export interface Cell { line: QuoteLine; net: Decimal; converted: Decimal | null; qtyMismatch: boolean; validated: boolean; method: Match["method"] }
export interface Row { requirement: Requirement; cells: Record<string, Cell[]>; bestQuoteId: string | null }
export interface QuoteSummary {
  quote: Quote; rate: { rate: Decimal; date: string; source: string } | null; coveredCount: number; missing: Requirement[];
  duplicates: Requirement[]; extras: QuoteLine[]; options: QuoteLine[]; totalNet: Decimal; totalConverted: Decimal | null;
}

/**
 * Construit la matrice besoins × devis. Seuls les rapprochements validés entrent dans les totaux.
 * Les montants convertis exigent un taux daté ; sinon `converted = null` (pas d'addition de devises).
 */
export function buildComparison(reqs: Requirement[], quotes: Quote[], lines: QuoteLine[], matches: Match[], target: string, rates: FxRate[], today: string) {
  const matchByLine = new Map(matches.map((m) => [m.quote_line_id, m]));
  const linesByQuote = new Map<string, QuoteLine[]>();
  for (const l of lines) linesByQuote.set(l.quote_id, [...(linesByQuote.get(l.quote_id) ?? []), l]);
  const rateByQuote = new Map(quotes.map((q) => [q.id, findRate(rates, q.currency, target, q.quote_date ?? today)]));

  const rows: Row[] = reqs.map((r) => ({ requirement: r, cells: {}, bestQuoteId: null }));
  const rowById = new Map(rows.map((r) => [r.requirement.id, r]));
  const summaries: QuoteSummary[] = quotes.map((q) => {
    const rate = rateByQuote.get(q.id) ?? null;
    const qLines = linesByQuote.get(q.id) ?? [];
    const extras: QuoteLine[] = [];
    let totalNet = D(0);
    for (const l of qLines) {
      const m = matchByLine.get(l.id);
      const net = lineNet(l);
      if (!m) { extras.push(l); continue; }
      const row = rowById.get(m.requirement_id);
      if (!row) continue;
      const cell: Cell = {
        line: l, net, converted: rate ? net.mul(rate.rate) : null,
        qtyMismatch: !D(l.quantity).eq(D(row.requirement.quantity)), validated: m.validated, method: m.method,
      };
      (row.cells[q.id] ??= []).push(cell);
      if (m.validated && !l.is_option) totalNet = totalNet.plus(net);
    }
    const covered = rows.filter((r) => (r.cells[q.id] ?? []).some((c) => c.validated));
    return {
      quote: q, rate, coveredCount: covered.length,
      missing: rows.filter((r) => !(r.cells[q.id] ?? []).some((c) => c.validated)).map((r) => r.requirement),
      duplicates: rows.filter((r) => (r.cells[q.id] ?? []).filter((c) => c.validated && !c.line.is_option).length > 1).map((r) => r.requirement),
      extras, options: qLines.filter((l) => l.is_option), totalNet,
      totalConverted: rate ? totalNet.mul(rate.rate) : null,
    };
  });
  // Meilleur prix par besoin (ramené à la quantité demandée, devise cible, lignes validées hors options)
  for (const row of rows) {
    let best: { q: string; v: Decimal } | null = null;
    for (const [qid, cells] of Object.entries(row.cells)) {
      const valid = cells.filter((c) => c.validated && !c.line.is_option && c.converted);
      if (valid.length !== 1) continue;
      const c = valid[0]!;
      const perUnit = c.converted!.div(D(c.line.quantity));
      const v = perUnit.mul(D(row.requirement.quantity));
      if (!best || v.lt(best.v)) best = { q: qid, v };
    }
    row.bestQuoteId = best?.q ?? null;
  }
  return { rows, summaries };
}

/** Brouillon de négociation (texte à relire ; jamais envoyé automatiquement). */
export function negotiationDraft(summary: QuoteSummary, rows: Row[], opportunityTitle: string, lang: "fr" | "en" = "fr"): string {
  const gaps = summary.missing.map((r) => `- ${r.reference ?? ""} ${r.designation} (${r.quantity} ${r.unit})`.replace(/\s+/g, " "));
  const pricier = rows.filter((r) => r.bestQuoteId && r.bestQuoteId !== summary.quote.id && (r.cells[summary.quote.id] ?? []).some((c) => c.validated))
    .map((r) => `- ${r.requirement.designation}`);
  if (lang === "en") {
    return [`Subject: ${opportunityTitle} — your quotation`, "", "Hello,", "", "Thank you for your quotation. Before finalising our comparison, could you:",
      gaps.length ? `\n1. Quote the following missing items:\n${gaps.join("\n")}` : "",
      pricier.length ? `\n2. Review your pricing on these items, where we hold more competitive offers:\n${pricier.join("\n")}` : "",
      "\nPlease also confirm lead time, warranty, training, after-sales service, Incoterm and payment terms.", "", "Best regards,"].filter(Boolean).join("\n");
  }
  return [`Objet : ${opportunityTitle} — votre offre`, "", "Bonjour,", "", "Merci pour votre offre. Avant de finaliser notre comparaison, pourriez-vous :",
    gaps.length ? `\n1. Chiffrer les articles suivants, absents de votre offre :\n${gaps.join("\n")}` : "",
    pricier.length ? `\n2. Revoir vos prix sur ces articles, pour lesquels nous disposons d'offres plus compétitives :\n${pricier.join("\n")}` : "",
    "\nMerci de confirmer également délai, garantie, formation, SAV, Incoterm et conditions de paiement.", "", "Cordialement,"].filter(Boolean).join("\n");
}
