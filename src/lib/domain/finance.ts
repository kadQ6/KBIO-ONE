/**
 * Indicateurs financiers d'un projet, en devise projet (montants des pièces convertis avec le taux conservé sur chaque pièce).
 * Règles anti double comptage :
 *  - engagé par commande = max(valeur commandée, facturé sur la commande) ; coût encouru par commande = max(reçu, facturé)
 *  - les factures fournisseur hors commande et les notes de frais approuvées s'ajoutent une seule fois
 *  - le paiement n'ajoute jamais de coût : il alimente uniquement le décaissé (trésorerie)
 * Coûts/budget/marge en HT ; trésorerie, créances et dettes en TTC.
 */
import { D, Decimal, roundMoney, type Num } from "./money";

export const BUDGET_CATEGORIES = ["equipement", "transport", "douane", "installation", "personnel", "sous_traitance", "mobilisation", "risque", "autre"] as const;
export const PO_STATUSES = ["demande", "approuvee", "envoyee", "recue_partielle", "recue", "annulee"] as const;
export const PO_TRANSITIONS: Record<(typeof PO_STATUSES)[number], (typeof PO_STATUSES)[number][]> = {
  demande: ["approuvee", "annulee"],
  approuvee: ["envoyee", "demande", "annulee"],
  envoyee: ["annulee"],
  recue_partielle: [],
  recue: [],
  annulee: [],
};
export const INVOICE_STATUSES = ["brouillon", "validee", "annulee"] as const;
export const EXPENSE_STATUSES = ["soumise", "approuvee", "remboursee", "rejetee"] as const;
export const EXPENSE_CATEGORIES = ["transport", "hebergement", "repas", "materiel", "autre"] as const;
export const PAYMENT_METHODS = ["virement", "cheque", "especes", "carte", "compensation", "autre"] as const;

export interface FinInvoice {
  id: string; direction: "client" | "fournisseur"; kind: "facture" | "avoir"; status: string; po_id: string | null;
  amount_ht: Num; amount_ttc: Num; fx_rate: Num; due_date: string | null;
  /** Total affecté (devise facture) */ allocated: Num;
  /** Avoirs validés imputés (TTC, devise facture) */ credited: Num;
}
export interface FinPo { id: string; status: string; fx_rate: Num; lines: { quantity: Num; received_qty: Num; unit_price: Num; tax_pct?: Num | null }[] }
export interface FinExpense { status: string; amount_ttc: Num; tax_amount: Num; fx_rate: Num }
export interface FinAllocation { direction: "client" | "fournisseur"; amount_project: Num }
export interface FinanceInput {
  currency: string; today: string;
  contracts: Num[]; budget: Num | null;
  pos: FinPo[]; invoices: FinInvoice[]; expenses: FinExpense[]; allocations: FinAllocation[];
  /** Coût RH (affectations × coût employeur), déjà en devise projet : engagé = tous mois affectés, encouru = mois écoulés */
  hr?: { committed: Num; incurred: Num };
}

const sign = (i: Pick<FinInvoice, "kind">) => (i.kind === "avoir" ? -1 : 1);

/** Reste dû d'une facture (devise facture, TTC). */
export function invoiceOpen(i: FinInvoice): Decimal {
  if (i.status !== "validee" || i.kind !== "facture") return D(0);
  const open = D(i.amount_ttc).minus(i.allocated).minus(i.credited);
  return open.isNegative() ? D(0) : open;
}

export function projectFinance(input: FinanceInput) {
  const valid = input.invoices.filter((i) => i.status === "validee");
  const htProj = (i: FinInvoice) => D(i.amount_ht).mul(i.fx_rate).mul(sign(i));
  const sum = (xs: Decimal[]) => xs.reduce((a, b) => a.plus(b), D(0));

  const contracted = sum(input.contracts.map((c) => D(c)));
  const invoiced = sum(valid.filter((i) => i.direction === "client").map(htProj));

  let committed = D(0), incurred = D(0), uninvoicedTtc = D(0);
  for (const po of input.pos) {
    if (po.status === "demande" || po.status === "annulee") continue;
    const value = sum(po.lines.map((l) => D(l.quantity).mul(l.unit_price))).mul(po.fx_rate);
    const received = sum(po.lines.map((l) => D(l.received_qty).mul(l.unit_price))).mul(po.fx_rate);
    const poInvoices = valid.filter((i) => i.direction === "fournisseur" && i.po_id === po.id);
    const billed = sum(poInvoices.map(htProj));
    committed = committed.plus(Decimal.max(value, billed));
    incurred = incurred.plus(Decimal.max(received, billed));
    // Décaissement encore à venir hors dettes : commande TTC non encore facturée (reçue ou non)
    const valueTtc = sum(po.lines.map((l) => D(l.quantity).mul(l.unit_price).mul(D(1).plus(D(l.tax_pct ?? 0).div(100))))).mul(po.fx_rate);
    const billedTtc = sum(poInvoices.map((i) => D(i.amount_ttc).mul(i.fx_rate).mul(sign(i))));
    uninvoicedTtc = uninvoicedTtc.plus(Decimal.max(valueTtc.minus(billedTtc), 0));
  }
  const outsidePo = sum(valid.filter((i) => i.direction === "fournisseur" && !i.po_id).map(htProj));
  const okExpenses = input.expenses.filter((e) => e.status === "approuvee" || e.status === "remboursee");
  const expensesHt = sum(okExpenses.map((e) => D(e.amount_ttc).minus(e.tax_amount).mul(e.fx_rate)));
  const hrCommitted = D(input.hr?.committed), hrIncurred = D(input.hr?.incurred);
  committed = committed.plus(outsidePo).plus(expensesHt).plus(hrCommitted);
  incurred = incurred.plus(outsidePo).plus(expensesHt).plus(hrIncurred);

  const invoicedTtc = sum(valid.filter((i) => i.direction === "client").map((i) => D(i.amount_ttc).mul(i.fx_rate).mul(sign(i))));
  const expensesToReimburse = sum(input.expenses.filter((e) => e.status === "approuvee").map((e) => D(e.amount_ttc).mul(e.fx_rate)));
  const collected = sum(input.allocations.filter((a) => a.direction === "client").map((a) => D(a.amount_project)));
  const disbursed = sum(input.allocations.filter((a) => a.direction === "fournisseur").map((a) => D(a.amount_project)))
    .plus(sum(input.expenses.filter((e) => e.status === "remboursee").map((e) => D(e.amount_ttc).mul(e.fx_rate))));

  const openProj = (i: FinInvoice) => invoiceOpen(i).mul(i.fx_rate);
  const receivableOpen = sum(valid.filter((i) => i.direction === "client").map(openProj));
  const receivableDue = sum(valid.filter((i) => i.direction === "client" && i.due_date !== null && i.due_date < input.today).map(openProj));
  const payableOpen = sum(valid.filter((i) => i.direction === "fournisseur").map(openProj));

  const budget = input.budget === null ? null : D(input.budget);
  const remainingToCommit = budget ? budget.minus(committed) : null;
  // Coût final = encouru + restes estimés sans doublon : engagements non encore encourus + budget non engagé
  const remaining = Decimal.max(committed.minus(incurred), 0).plus(budget ? Decimal.max(budget.minus(committed), 0) : 0);
  const estimatedFinalCost = incurred.plus(remaining);
  const revenue = contracted;
  const margin = revenue.isZero() ? null : revenue.minus(estimatedFinalCost);
  const r = (v: Decimal) => roundMoney(v, input.currency);
  return {
    contracted: r(contracted), invoiced: r(invoiced), collected: r(collected), committed: r(committed), incurred: r(incurred),
    disbursed: r(disbursed), budget: budget ? r(budget) : null, remainingToCommit: remainingToCommit ? r(remainingToCommit) : null,
    remainingToInvoice: r(contracted.minus(invoiced)), payableOpen: r(payableOpen), receivableOpen: r(receivableOpen), receivableDue: r(receivableDue),
    treasury: r(collected.minus(disbursed)), estimatedFinalCost: r(estimatedFinalCost),
    margin: margin ? r(margin) : null, marginRate: margin && !revenue.isZero() ? margin.div(revenue) : null,
    overBudget: budget ? committed.gt(budget) : false,
    hrCommitted: r(hrCommitted), hrIncurred: r(hrIncurred),
    /** Facturé client TTC (base du taux d'encaissement : l'encaissé est TTC) */
    invoicedTtc: r(invoicedTtc),
    /** Commandes TTC non encore facturées par les fournisseurs (décaissements à venir, hors dettes ouvertes) */
    uninvoicedTtc: r(uninvoicedTtc),
    /** Notes de frais approuvées non remboursées (TTC) */
    expensesToReimburse: r(expensesToReimburse),
  };
}
export type ProjectFinance = ReturnType<typeof projectFinance>;

/** Suggestions de rapprochement bancaire : même montant signé, devise du compte, ±10 jours, référence bonus. */
export interface BankTx { id: string; booked_on: string; amount: Num; label: string; reference: string | null }
export interface PaymentCandidate { id: string; paid_on: string; amount: Num; direction: "encaissement" | "decaissement"; reference: string | null; org_name: string }
export function suggestReconciliations(txs: BankTx[], payments: PaymentCandidate[], maxDays = 10) {
  const used = new Set<string>();
  const days = (a: string, b: string) => Math.abs((Date.parse(a) - Date.parse(b)) / 86_400_000);
  const out: { transactionId: string; paymentId: string; score: number }[] = [];
  for (const tx of txs) {
    let best: { p: PaymentCandidate; score: number } | null = null;
    for (const p of payments) {
      if (used.has(p.id)) continue;
      const signed = p.direction === "encaissement" ? D(p.amount) : D(p.amount).neg();
      if (!signed.eq(D(tx.amount))) continue;
      const dd = days(tx.booked_on, p.paid_on);
      if (dd > maxDays) continue;
      const text = `${tx.label} ${tx.reference ?? ""}`.toLowerCase();
      const refHit = !!p.reference && text.includes(p.reference.toLowerCase());
      const nameHit = p.org_name.length > 3 && text.includes(p.org_name.toLowerCase().slice(0, 12));
      const score = 1 - dd / (maxDays * 2) + (refHit ? 0.5 : 0) + (nameHit ? 0.2 : 0);
      if (!best || score > best.score) best = { p, score };
    }
    if (best) { used.add(best.p.id); out.push({ transactionId: tx.id, paymentId: best.p.id, score: Math.round(best.score * 100) / 100 }); }
  }
  return out;
}

/** Brouillon de relance client (texte à relire ; aucun envoi automatique). */
export function dunningDraft(inv: { number: string; issue_date: string; due_date: string; open: string; currency: string }, client: string, lang: "fr" | "en" = "fr") {
  if (lang === "en") {
    return `Subject: Invoice ${inv.number} — payment reminder\n\nDear ${client},\n\nUnless we are mistaken, invoice ${inv.number} dated ${inv.issue_date}, due on ${inv.due_date}, still shows an outstanding balance of ${inv.open} ${inv.currency}.\n\nCould you please let us know the expected payment date, or disregard this message if payment has been made.\n\nBest regards,`;
  }
  return `Objet : Facture ${inv.number} — relance\n\nBonjour,\n\nSauf erreur de notre part, la facture ${inv.number} du ${inv.issue_date}, échue le ${inv.due_date}, présente un solde de ${inv.open} ${inv.currency} restant dû par ${client}.\n\nPourriez-vous nous indiquer la date de règlement prévue, ou ne pas tenir compte de ce message si le paiement a été effectué ?\n\nCordialement,`;
}

/** Import de relevé bancaire : colonnes date / libellé / montant (ou débit-crédit) / référence. */
const BANK_SYN: Record<"date" | "label" | "amount" | "debit" | "credit" | "reference", string[]> = {
  date: ["date", "date operation", "date comptable", "booking date", "date valeur", "value date"],
  label: ["libelle", "libellé", "label", "description", "intitule", "details", "narrative"],
  amount: ["montant", "amount", "somme"],
  debit: ["debit", "débit", "withdrawal"],
  credit: ["credit", "crédit", "deposit"],
  reference: ["reference", "référence", "ref", "piece", "pièce"],
};
const norm = (s: unknown) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

export function parseBankStatement(rows: unknown[][]): { lines: { booked_on: string; amount: string; label: string; reference: string | null; row: number }[]; errors: number } {
  let header = -1;
  let map: Partial<Record<keyof typeof BANK_SYN, number>> = {};
  for (let i = 0; i < Math.min(rows.length, 15) && header < 0; i++) {
    const m: typeof map = {};
    (rows[i] ?? []).forEach((c, col) => {
      const n = norm(c);
      for (const [k, syns] of Object.entries(BANK_SYN) as [keyof typeof BANK_SYN, string[]][]) {
        if (m[k] === undefined && syns.some((s) => n === norm(s))) { m[k] = col; break; }
      }
    });
    if (m.date !== undefined && m.label !== undefined && (m.amount !== undefined || m.debit !== undefined || m.credit !== undefined)) { header = i; map = m; }
  }
  if (header < 0) return { lines: [], errors: rows.length };
  const num = (v: unknown) => {
    if (typeof v === "number") return D(v);
    const s = String(v ?? "").replace(/\s| /g, "").replace(/[^\d,.\-]/g, "");
    if (!s) return null;
    const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
    const dec = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
    try { return D(dec); } catch { return null; }
  };
  const date = (v: unknown): string | null => {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    const s = String(v ?? "").trim();
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
    if (m) return `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
    return null;
  };
  const lines: { booked_on: string; amount: string; label: string; reference: string | null; row: number }[] = [];
  let errors = 0;
  for (let i = header + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    if (r.every((c) => c === null || c === undefined || String(c).trim() === "")) continue;
    const d = date(r[map.date!]);
    let amount: Decimal | null = null;
    if (map.amount !== undefined) amount = num(r[map.amount]);
    else {
      const deb = map.debit !== undefined ? num(r[map.debit]) : null;
      const cred = map.credit !== undefined ? num(r[map.credit]) : null;
      amount = (cred ?? D(0)).minus(deb ? deb.abs() : D(0));
    }
    const label = String(r[map.label!] ?? "").trim();
    if (!d || !amount || amount.isZero() || !label) { errors++; continue; }
    const ref = map.reference !== undefined ? String(r[map.reference] ?? "").trim() || null : null;
    lines.push({ booked_on: d, amount: amount.toFixed(2), label: label.slice(0, 500), reference: ref, row: i + 1 });
  }
  return { lines, errors };
}

/** Clé de dédoublonnage d'une ligne de relevé (réimport sans doublon). Les lignes identiques d'un même relevé sont distinguées par leur rang. */
export function bankDedupeKeys(lines: { booked_on: string; amount: string; label: string; reference: string | null }[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const base = `${l.booked_on}|${l.amount}|${norm(l.label)}|${norm(l.reference)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}|${n}`;
  });
}

/** Montants d'une ligne de facture (miroir des colonnes calculées en base). */
export function invoiceLineAmounts(l: { quantity: Num; unit_price: Num; discount_pct: Num; tax_pct: Num }) {
  const ht = D(l.quantity).mul(l.unit_price).mul(D(1).minus(D(l.discount_pct).div(100))).toDecimalPlaces(2);
  const tax = ht.mul(l.tax_pct).div(100).toDecimalPlaces(2);
  return { ht, tax, ttc: ht.plus(tax) };
}

/**
 * Rapprochement d'une ligne de facture fournisseur avec sa ligne de commande (contrôle à trois voies, non bloquant) :
 * écart de prix unitaire net, quantité facturée au total (autres factures validées + cette ligne) supérieure à la quantité reçue.
 */
export function poLineMatch(l: { quantity: Num; unit_price: Num; discount_pct: Num }, po: { unit_price: Num; quantity: Num; received_qty: Num; billed_other: Num }) {
  const net = D(l.unit_price).mul(D(1).minus(D(l.discount_pct).div(100)));
  const billed = D(po.billed_other).plus(l.quantity);
  return { priceGap: !net.toDecimalPlaces(4).eq(D(po.unit_price).toDecimalPlaces(4)), overReceived: billed.gt(po.received_qty), overOrdered: billed.gt(po.quantity), billed };
}

/* ------------------------------------------------- TVA récupérable (décision V1 du 2026-12-06) */
export const VAT_RECOVERY_STATUSES = ["a_recuperer", "declaree", "recuperee", "non_recuperable"] as const;
export type VatRecoveryStatus = (typeof VAT_RECOVERY_STATUSES)[number];
/** Une TVA non récupérée passe en retard ce nombre de mois après la date de facture. */
export const VAT_RECOVERY_LATE_MONTHS = 1;

/** Date (AAAA-MM-JJ) à partir de laquelle la TVA est en retard : date de facture + N mois (fin de mois si le jour n'existe pas). */
export function vatLateFrom(issueDate: string, months = VAT_RECOVERY_LATE_MONTHS): string {
  const [y, m, d] = issueDate.slice(0, 10).split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12), nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** En retard : TVA ni récupérée ni écartée, et délai dépassé (strictement après la date limite). */
export function vatIsLate(issueDate: string, status: VatRecoveryStatus, today: string, months = VAT_RECOVERY_LATE_MONTHS): boolean {
  if (status === "recuperee" || status === "non_recuperable") return false;
  return today.slice(0, 10) > vatLateFrom(issueDate, months);
}

/* ------------------------------------------- Contrôle à trois voies commande / réception / facture (2026-12-11) */
export interface MatchPoLine { id: string; line_no: number; reference: string | null; designation: string; quantity: Num; unit_price: Num; received_qty: Num }
export interface MatchInvoiceLine { invoice_id: string; number: string; kind: "facture" | "avoir"; po_line_id: string | null; reference: string | null; description: string; quantity: Num; unit_price: Num; discount_pct: Num }
export type MatchStatus = "ok" | "ecart" | "en_cours";
const normRef = (r: string | null) => (r ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Ligne à ligne : quantités commandée / reçue / facturée (avoirs déduits), prix unitaire net facturé vs prix commande,
 * référence facturée vs référence commandée. Écart = facturé > reçu, facturé > commandé, prix différent ou référence différente.
 * « En cours » = pas d'écart mais réception ou facturation incomplète. Lignes de facture non rattachées listées à part.
 */
export function threeWayMatch(po: MatchPoLine[], inv: MatchInvoiceLine[]) {
  const rows = po.map((l) => {
    const mine = inv.filter((i) => i.po_line_id === l.id);
    const sign = (i: MatchInvoiceLine) => (i.kind === "avoir" ? -1 : 1);
    const invoiced = mine.reduce((s, i) => s.plus(D(i.quantity).mul(sign(i))), D(0));
    const net = (i: MatchInvoiceLine) => D(i.unit_price).mul(D(1).minus(D(i.discount_pct).div(100)));
    const priceDelta = mine.reduce((s, i) => s.plus(net(i).minus(l.unit_price).mul(i.quantity).mul(sign(i))), D(0)).toDecimalPlaces(2);
    const priceLines = mine.filter((i) => !net(i).toDecimalPlaces(4).eq(D(l.unit_price).toDecimalPlaces(4)));
    const refLines = l.reference ? mine.filter((i) => i.reference && normRef(i.reference) !== normRef(l.reference)) : [];
    const ordered = D(l.quantity), received = D(l.received_qty);
    const gaps = {
      overReceived: invoiced.gt(received), overOrdered: invoiced.gt(ordered),
      price: priceLines.length > 0, reference: refLines.length > 0,
    };
    const hasGap = gaps.overReceived || gaps.overOrdered || gaps.price || gaps.reference;
    const status: MatchStatus = hasGap ? "ecart" : received.gte(ordered) && invoiced.gte(received) ? "ok" : "en_cours";
    return {
      id: l.id, line_no: l.line_no, reference: l.reference, designation: l.designation, unit_price: D(l.unit_price),
      ordered, received, invoiced, toInvoice: Decimal.max(received.minus(invoiced), 0), priceDelta,
      invoicedPrices: [...new Set(mine.map((i) => net(i).toDecimalPlaces(4).toString()))],
      invoicedRefs: [...new Set(mine.map((i) => i.reference).filter((r): r is string => !!r))],
      invoices: [...new Map(mine.map((i) => [i.invoice_id, i.number])).entries()].map(([id, number]) => ({ id, number })),
      gaps, status,
    };
  });
  const unmatched = inv.filter((i) => !i.po_line_id || !po.some((l) => l.id === i.po_line_id));
  return {
    rows, unmatched,
    summary: { lines: rows.length, gaps: rows.filter((r) => r.status === "ecart").length, ok: rows.filter((r) => r.status === "ok").length, unmatched: unmatched.length,
      priceDelta: rows.reduce((s, r) => s.plus(r.priceDelta), D(0)) },
  };
}
