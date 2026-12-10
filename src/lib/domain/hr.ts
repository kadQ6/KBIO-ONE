/**
 * RH projets : coût employeur mensuel × affectation (% du temps par mois et par projet).
 * Mois = premier jour du mois (YYYY-MM-01). Conversion en devise projet au taux daté de fin de mois (dernier taux connu ≤ date),
 * jamais de conversion implicite : un taux absent est signalé et le montant exclu.
 */
import { D, Decimal, findRate, roundMoney, type FxRate, type Num } from "./money";

export const HR_CONTRACT_TYPES = ["cdi", "cdd", "mission", "freelance", "sous_traitance", "stage", "autre"] as const;
/** Nombre maximal de mois affectés en une seule saisie (5 ans) */
export const MAX_ALLOCATION_MONTHS = 60;

export const monthOf = (day: string) => `${day.slice(0, 7)}-01`;

/** Mois de `from` à `to` inclus (YYYY-MM-01) ; vide si incohérent ou trop long. */
export function monthsBetween(from: string, to: string): string[] {
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7));
  const ty = Number(to.slice(0, 4)), tm = Number(to.slice(5, 7));
  if (![y, m, ty, tm].every(Number.isFinite) || y * 12 + m > ty * 12 + tm) return [];
  const out: string[] = [];
  while (y * 12 + m <= ty * 12 + tm) {
    out.push(`${y}-${String(m).padStart(2, "0")}-01`);
    if (out.length > MAX_ALLOCATION_MONTHS) return [];
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

export function monthEnd(month: string): string {
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month.slice(0, 7)}-${String(last).padStart(2, "0")}`;
}

export interface HrRate { effective_from: string; currency: string; gross_salary: Num; employer_charges: Num; other_costs: Num }
export const rateTotal = (r: Pick<HrRate, "gross_salary" | "employer_charges" | "other_costs">) => D(r.gross_salary).plus(r.employer_charges).plus(r.other_costs);

/** Coût mensuel en vigueur pour un mois donné (dernier taux dont l'effet est ≤ mois). */
export function rateAt<T extends HrRate>(rates: T[], month: string): T | null {
  let best: T | null = null;
  for (const r of rates) if (r.effective_from <= month && (!best || r.effective_from > best.effective_from)) best = r;
  return best;
}

/** Charge mensuelle d'une personne : total des % par mois (contrôle ≤ 100 % aussi en base). */
export function loadByMonth(allocs: { month: string; percent: Num }[]): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  for (const a of allocs) out.set(a.month, (out.get(a.month) ?? D(0)).plus(a.percent));
  return out;
}

export interface HrCostRow { month: string; currency: string | null; counted: boolean; amount: Num; unpriced: number; fte?: Num }
export interface HrProjectCost {
  /** Tous mois affectés (engagé) / mois écoulés jusqu'au mois courant inclus (réalisé) — uniquement les personnes comptées en finance */
  committed: Decimal; incurred: Decimal;
  /** Coût hors finance (refacturé par facture fournisseur), pour information */
  excluded: Decimal;
  byMonth: Map<string, Decimal>;
  unpriced: number;
  missingFx: string[];
  /** Charge affectée en mois-ETP (toutes personnes) et part des mois écoulés : seule donnée RH renvoyée aux rôles sans accès aux coûts */
  fte: Decimal; fteIncurred: Decimal;
}

/** Agrège le coût RH d'un projet en devise projet. */
export function projectHrCost(rows: HrCostRow[], projectCurrency: string, rates: FxRate[], today: string): HrProjectCost {
  const cur = monthOf(today);
  const out: HrProjectCost = { committed: D(0), incurred: D(0), excluded: D(0), byMonth: new Map(), unpriced: 0, missingFx: [], fte: D(0), fteIncurred: D(0) };
  for (const r of rows) {
    out.unpriced += r.unpriced;
    out.fte = out.fte.plus(r.fte ?? 0);
    if (r.month <= cur) out.fteIncurred = out.fteIncurred.plus(r.fte ?? 0);
    if (!r.currency || D(r.amount).isZero()) continue;
    const fx = findRate(rates, r.currency, projectCurrency, monthEnd(r.month) < today ? monthEnd(r.month) : today);
    if (!fx) { const k = `${r.currency}→${projectCurrency}`; if (!out.missingFx.includes(k)) out.missingFx.push(k); continue; }
    const v = D(r.amount).mul(fx.rate);
    if (!r.counted) { out.excluded = out.excluded.plus(v); continue; }
    out.committed = out.committed.plus(v);
    if (r.month <= cur) out.incurred = out.incurred.plus(v);
    out.byMonth.set(r.month, (out.byMonth.get(r.month) ?? D(0)).plus(v));
  }
  out.committed = roundMoney(out.committed, projectCurrency);
  out.incurred = roundMoney(out.incurred, projectCurrency);
  out.excluded = roundMoney(out.excluded, projectCurrency);
  return out;
}

export const HR_ABSENCE_KINDS = ["conges", "formation", "indisponible", "autre"] as const;
export const HR_MISSION_STATUSES = ["prevue", "confirmee", "terminee", "annulee"] as const;

const dayNum = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000;
/** Jours calendaires communs à deux périodes inclusives (0 si disjointes). */
export function overlapDays(a: { start_on: string; end_on: string }, b: { start_on: string; end_on: string }): number {
  const s = Math.max(dayNum(a.start_on), dayNum(b.start_on)), e = Math.min(dayNum(a.end_on), dayNum(b.end_on));
  return e >= s ? e - s + 1 : 0;
}

/** Disponibilité d'une personne sur un mois : jours calendaires d'absence et de mission (missions annulées ignorées), charge affectée. */
export function monthAvailability(month: string, absences: { start_on: string; end_on: string }[], missions: { start_on: string; end_on: string; status: string }[], loadPct: Num) {
  const m = { start_on: month, end_on: monthEnd(month) };
  const days = overlapDays(m, m);
  const absent = Math.min(days, absences.reduce((a, x) => a + overlapDays(m, x), 0));
  const mission = Math.min(days, missions.filter((x) => x.status !== "annulee").reduce((a, x) => a + overlapDays(m, x), 0));
  const load = D(loadPct);
  return { days, absent, mission, load, free: Decimal.max(D(100).minus(load), 0) };
}

/** Missions actives chevauchant une absence (alerte de planification, non bloquante). */
export function missionConflicts<M extends { id: string; start_on: string; end_on: string; status: string }>(missions: M[], absences: { start_on: string; end_on: string }[]): M[] {
  return missions.filter((m) => m.status !== "annulee" && absences.some((a) => overlapDays(m, a) > 0));
}
