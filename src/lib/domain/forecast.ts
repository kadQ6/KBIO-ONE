import { D, Decimal, roundMoney, type Num } from "./money";

/**
 * Projection contractuelle (2026-12-11 ; requalifiée audit 2026-12) — pièces engagées uniquement, hors opportunités et scénarios. Calculs purs, sans base.
 * Outil de pilotage interne : ne remplace ni la comptabilité réglementaire ni le plan de trésorerie de l'expert-comptable.
 * Règles : aucune addition entre devises ; tout flux sans échéance connue reste « non daté » (jamais placé arbitrairement).
 */

export const HORIZONS = [30, 60, 90] as const;
export type Horizon = (typeof HORIZONS)[number];

export type FlowKind = "client" | "fournisseur" | "frais" | "paie";
/** Flux attendu : montant signé (+ encaissement, − décaissement), échéance ou null. */
export interface ForecastFlow { kind: FlowKind; currency: string; amount: Num; due: string | null }
export interface OpeningBalance { currency: string; amount: Num }

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface CurrencyForecast {
  currency: string;
  opening: Decimal;
  /** Solde projeté à J+30/60/90 (cumulé ; échus inclus dès J+30) */
  balance: Record<Horizon, Decimal>;
  /** Entrées / sorties par tranche (0-30, 31-60, 61-90) */
  inflows: Record<Horizon, Decimal>; outflows: Record<Horizon, Decimal>;
  /** Part des encaissements déjà échus (incertains) comptés à J+30 */
  overdueIn: Decimal; overdueOut: Decimal;
  /** Flux sans échéance ou au-delà de 90 j, hors solde */
  undatedIn: Decimal; undatedOut: Decimal; laterIn: Decimal; laterOut: Decimal;
  /** Premier horizon où le solde devient négatif */
  firstNegative: Horizon | null;
  hasBank: boolean;
}

/** Trésorerie prévisionnelle 30/60/90 j par devise : soldes bancaires + flux datés. */
export function cashForecast(today: string, opening: OpeningBalance[], flows: ForecastFlow[]): CurrencyForecast[] {
  const map = new Map<string, CurrencyForecast>();
  const zero = () => ({ 30: D(0), 60: D(0), 90: D(0) }) as Record<Horizon, Decimal>;
  const get = (c: string) => {
    let f = map.get(c);
    if (!f) {
      f = { currency: c, opening: D(0), balance: zero(), inflows: zero(), outflows: zero(), overdueIn: D(0), overdueOut: D(0),
        undatedIn: D(0), undatedOut: D(0), laterIn: D(0), laterOut: D(0), firstNegative: null, hasBank: false };
      map.set(c, f);
    }
    return f;
  };
  for (const o of opening) { const f = get(o.currency); f.opening = f.opening.plus(D(o.amount)); f.hasBank = true; }
  for (const fl of flows) {
    const a = D(fl.amount);
    if (a.isZero()) continue;
    const f = get(fl.currency);
    const isIn = a.isPositive();
    if (fl.due === null) { if (isIn) f.undatedIn = f.undatedIn.plus(a); else f.undatedOut = f.undatedOut.plus(a); continue; }
    const d = dayDiff(today, fl.due);
    if (d > 90) { if (isIn) f.laterIn = f.laterIn.plus(a); else f.laterOut = f.laterOut.plus(a); continue; }
    const h: Horizon = d <= 30 ? 30 : d <= 60 ? 60 : 90;
    if (d < 0) { if (isIn) f.overdueIn = f.overdueIn.plus(a); else f.overdueOut = f.overdueOut.plus(a); }
    if (isIn) f.inflows[h] = f.inflows[h].plus(a); else f.outflows[h] = f.outflows[h].plus(a);
  }
  for (const f of map.values()) {
    let run = f.opening;
    for (const h of HORIZONS) {
      run = run.plus(f.inflows[h]).plus(f.outflows[h]);
      f.balance[h] = roundMoney(run, f.currency);
      if (f.firstNegative === null && run.isNegative()) f.firstNegative = h;
    }
  }
  return [...map.values()].sort((a, b) => b.opening.abs().plus(b.inflows[30].abs()).cmp(a.opening.abs().plus(a.inflows[30].abs())) || a.currency.localeCompare(b.currency));
}

/** « noDueDate » : créance sans échéance saisie — ni « non échue » ni en retard, signalée à compléter. */
export const AGING_BUCKETS = ["noDueDate", "notDue", "d30", "d60", "d90", "over90"] as const;
export type AgingKey = (typeof AGING_BUCKETS)[number];
export function agingKey(today: string, due: string | null): AgingKey {
  if (due === null) return "noDueDate";
  const late = dayDiff(due, today);
  return late <= 0 ? "notDue" : late <= 30 ? "d30" : late <= 60 ? "d60" : late <= 90 ? "d90" : "over90";
}

/** Créances par ancienneté, par devise. */
export function receivablesAging(today: string, items: { currency: string; due: string | null; open: Num }[]) {
  const out = new Map<string, Record<AgingKey, Decimal> & { total: Decimal; count: number }>();
  for (const i of items) {
    const v = D(i.open);
    if (!v.gt(0)) continue;
    let r = out.get(i.currency);
    if (!r) { r = { noDueDate: D(0), notDue: D(0), d30: D(0), d60: D(0), d90: D(0), over90: D(0), total: D(0), count: 0 }; out.set(i.currency, r); }
    const k = agingKey(today, i.due);
    r[k] = r[k].plus(v); r.total = r.total.plus(v); r.count++;
  }
  return [...out.entries()].map(([currency, r]) => ({ currency, ...r })).sort((a, b) => b.total.cmp(a.total));
}

/** Concentration des créances par client (une devise) : parts triées, top N + autres, alerte si un client dépasse le seuil. */
export function receivablesConcentration(items: { orgId: string; org: string; open: Num }[], top = 5, threshold = 0.4) {
  const by = new Map<string, { orgId: string; org: string; open: Decimal; count: number }>();
  for (const i of items) {
    const v = D(i.open);
    if (!v.gt(0)) continue;
    const r = by.get(i.orgId) ?? { orgId: i.orgId, org: i.org, open: D(0), count: 0 };
    r.open = r.open.plus(v); r.count++;
    by.set(i.orgId, r);
  }
  const total = [...by.values()].reduce((s, r) => s.plus(r.open), D(0));
  const sorted = [...by.values()].sort((a, b) => b.open.cmp(a.open) || a.org.localeCompare(b.org));
  const share = (v: Decimal) => (total.isZero() ? 0 : v.div(total).toNumber());
  const rows = sorted.slice(0, top).map((r) => ({ ...r, share: share(r.open) }));
  const rest = sorted.slice(top).reduce((s, r) => s.plus(r.open), D(0));
  return {
    total, clients: sorted.length, rows,
    others: rest.isZero() ? null : { open: rest, share: share(rest), clients: sorted.length - top },
    topShare: rows[0]?.share ?? 0,
    alert: (rows[0]?.share ?? 0) > threshold,
  };
}

/** Indicateurs projet nécessaires au besoin de financement (sous-ensemble de `projectFinance`). */
export interface ProjectCashInput {
  treasury: Num; receivableOpen: Num; payableOpen: Num; remainingToInvoice: Num;
  uninvoicedTtc: Num; expensesToReimburse: Num; hrCommitted: Num; hrIncurred: Num;
}

/**
 * Besoin de financement d'un projet (ordre de grandeur, devise projet, flux de trésorerie TTC) :
 * position = trésorerie projet (encaissé − décaissé) + créances ouvertes − dettes fournisseurs ouvertes
 *            − commandes non encore facturées (TTC, reçues ou non) − notes de frais à rembourser − coûts RH des mois à venir.
 * Besoin = max(0, −position). Le reste à facturer (HT) est indiqué à part : il couvrira le besoin une fois facturé et encaissé.
 */
export function financingNeed(p: ProjectCashInput, currency: string) {
  const hrPending = Decimal.max(D(p.hrCommitted).minus(p.hrIncurred), 0);
  const pending = D(p.uninvoicedTtc).plus(p.expensesToReimburse).plus(hrPending);
  const position = D(p.treasury).plus(p.receivableOpen).minus(p.payableOpen).minus(pending);
  const need = position.isNegative() ? position.neg() : D(0);
  const r = (v: Decimal) => roundMoney(v, currency);
  return { position: r(position), need: r(need), pendingCommitments: r(pending), remainingToInvoice: r(D(p.remainingToInvoice)), coveredByBilling: need.isZero() || D(p.remainingToInvoice).gte(need) };
}

/**
 * Engagements hors budget : par projet et catégorie, engagé (commandes) au-delà du budget validé de la catégorie,
 * ou commandes sur un projet sans budget validé.
 */
export function offBudget(rows: { projectId: string; category: string | null; committed: Num; budget: Num | null; hasBudget: boolean }[]) {
  const out: { projectId: string; category: string | null; committed: Decimal; budget: Decimal | null; over: Decimal; reason: "noBudget" | "overCategory" | "noCategory" }[] = [];
  for (const r of rows) {
    const c = D(r.committed);
    if (!c.gt(0)) continue;
    if (!r.hasBudget) { out.push({ projectId: r.projectId, category: r.category, committed: c, budget: null, over: c, reason: "noBudget" }); continue; }
    const b = r.budget === null ? D(0) : D(r.budget);
    if (c.gt(b)) out.push({ projectId: r.projectId, category: r.category, committed: c, budget: b, over: c.minus(b), reason: r.category === null ? "noCategory" : "overCategory" });
  }
  return out.sort((a, b) => b.over.cmp(a.over));
}

/** Coûts RH prévisionnels : somme des mois à venir (mois courant inclus) par devise. */
export function hrForecast(today: string, projects: { currency: string; byMonth: Map<string, Num> }[], months = 3) {
  const keys: string[] = [];
  const [y, m] = today.split("-").map(Number) as [number, number];
  for (let i = 0; i < months; i++) { const d = new Date(Date.UTC(y, m - 1 + i, 1)); keys.push(d.toISOString().slice(0, 7)); }
  const out = new Map<string, Decimal[]>();
  for (const p of projects) {
    for (const [k, v] of p.byMonth) {
      const idx = keys.indexOf(k.slice(0, 7));
      if (idx < 0) continue;
      const arr = out.get(p.currency) ?? keys.map(() => D(0));
      arr[idx] = arr[idx]!.plus(D(v));
      out.set(p.currency, arr);
    }
  }
  return { months: keys, byCurrency: [...out.entries()].map(([currency, values]) => ({ currency, values, total: values.reduce((s, v) => s.plus(v), D(0)) })) };
}
