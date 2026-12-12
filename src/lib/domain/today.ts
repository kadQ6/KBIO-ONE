/** Priorisation déterministe des actions pour « Aujourd'hui » (motif explicite, testable). */
export interface PrioritizableAction { status: string; priority: number; due_date: string | null }
export type Reason = { key: "overdue" | "dueToday" | "dueSoon" | "blocked" | "critical" | "noDate"; days?: number };

const DAY = 86_400_000;

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / DAY);
}

export function scoreAction(a: PrioritizableAction, todayIso: string): { score: number; reasons: Reason[] } {
  const reasons: Reason[] = [];
  let score = 0;
  if (a.status === "bloquee") { score += 80; reasons.push({ key: "blocked" }); }
  if (a.due_date) {
    const diff = daysBetween(todayIso, a.due_date);
    if (diff < 0) { score += 100 + Math.min(-diff, 60) * 2; reasons.push({ key: "overdue", days: -diff }); }
    else if (diff === 0) { score += 70; reasons.push({ key: "dueToday" }); }
    else if (diff <= 7) { score += 50 - diff * 4; reasons.push({ key: "dueSoon", days: diff }); }
  } else {
    score += 5;
    reasons.push({ key: "noDate" });
  }
  if (a.priority === 1) { score += 30; reasons.push({ key: "critical" }); }
  else if (a.priority === 2) score += 15;
  else if (a.priority === 3) score += 5;
  return { score, reasons };
}

export function prioritize<T extends PrioritizableAction>(items: T[], todayIso: string, limit = 15): (T & { score: number; reasons: Reason[] })[] {
  return items
    .map((a) => ({ ...a, ...scoreAction(a, todayIso) }))
    .sort((x, y) => y.score - x.score || (x.due_date ?? "9999").localeCompare(y.due_date ?? "9999"))
    .slice(0, limit);
}

/** Santé d'un projet pour le portefeuille : critique (rouge), vigilance (orange), conforme (vert). Motifs vérifiables. */
export type Health = "critique" | "vigilance" | "ok";
export function projectHealth(p: { status: string; blocking: number; late_ms: number; crit_risks: number }): Health {
  if (p.status === "suspendu" || p.blocking > 0) return "critique";
  if (p.late_ms > 0 || p.crit_risks > 0) return "vigilance";
  return "ok";
}

/** Totaux par devise, sans jamais additionner deux devises différentes. Tri : montant décroissant. */
export function totalsByCurrency(rows: { currency: string; amount: number }[]): { currency: string; amount: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) if (Number.isFinite(r.amount)) m.set(r.currency, (m.get(r.currency) ?? 0) + r.amount);
  return [...m].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => b.amount - a.amount);
}

// ---------------------------------------------------------------------------
// Tableau de bord (2026-12-08) : calculs purs, testés
// ---------------------------------------------------------------------------
/** Date du jour AAAA-MM-JJ dans un fuseau horaire donné (et non en UTC : à Djibouti, 00 h–03 h serait la veille). */
export function isoDayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Date du jour dans le fuseau du navigateur (composants client). */
export function localIsoDay(now: Date = new Date()): string {
  return isoDayIn(Intl.DateTimeFormat().resolvedOptions().timeZone, now);
}

/** Ajoute n jours à une date AAAA-MM-JJ. */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Lundi de la semaine (ISO) d'une date AAAA-MM-JJ. */
export function weekStart(iso: string): string {
  const dow = new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = dimanche
  return addDays(iso, -((dow + 6) % 7));
}

/** Bornes utiles au mois : début du mois, début du mois précédent, même jour du mois précédent (borné à sa fin), début il y a 5 mois. */
export function monthBounds(iso: string): { monthStart: string; prevStart: string; prevSameDay: string; sixStart: string } {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const first = (yy: number, mm: number) => new Date(Date.UTC(yy, mm - 1, 1)).toISOString().slice(0, 10);
  const prevLast = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  const prev = new Date(Date.UTC(y, m - 2, Math.min(d, prevLast))).toISOString().slice(0, 10);
  return { monthStart: first(y, m), prevStart: first(y, m - 1), prevSameDay: prev, sixStart: first(y, m - 5) };
}

/** Les 6 derniers mois (AAAA-MM), du plus ancien au mois courant. */
export function lastMonths(iso: string, n = 6): string[] {
  const [y, m] = iso.split("-").map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1)).toISOString().slice(0, 7));
}

/** Variation en % (arrondie) ; null si la base est nulle (pas de pourcentage trompeur). */
export function trendPct(current: number, previous: number): number | null {
  if (!(previous > 0)) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/** Tranche d'ancienneté d'une créance échue : 0 = 1–30 j, 1 = 31–60 j, 2 = 61–90 j, 3 = plus de 90 j. */
export function agingBucket(daysLate: number): 0 | 1 | 2 | 3 {
  return daysLate <= 30 ? 0 : daysLate <= 60 ? 1 : daysLate <= 90 ? 2 : 3;
}

/** Référence de comparaison entre devises : devise préférée et équivalences (1 unité = x devise préférée). */
export interface CurrencyRef { preferred: string | null; toRef: Record<string, number> }

/**
 * Devise principale ; les autres sont signalées, jamais additionnées. Les montants bruts de devises différentes ne sont
 * jamais comparés entre eux (69 200 DJF ne « pèsent » pas plus que 6 200 €) :
 *  1. si des taux couvrent toutes les devises présentes : plus gros montant converti ;
 *  2. sinon la devise préférée (entité) si elle est présente ;
 *  3. sinon la devise qui compte le plus de pièces, puis l'ordre alphabétique.
 */
export function mainCurrency(rows: { currency: string; amount: number }[], ref?: CurrencyRef | null): { currency: string | null; others: string[] } {
  const totals = totalsByCurrency(rows).filter((r) => r.amount > 0);
  const count = new Map<string, number>();
  for (const r of rows) if (Number.isFinite(r.amount) && r.amount > 0) count.set(r.currency, (count.get(r.currency) ?? 0) + 1);
  const byCount = (a: { currency: string }, b: { currency: string }) => (count.get(b.currency) ?? 0) - (count.get(a.currency) ?? 0) || a.currency.localeCompare(b.currency);
  let order: string[];
  if (ref && totals.length > 1 && totals.every((t) => ref.toRef[t.currency] !== undefined)) {
    order = [...totals].sort((a, b) => b.amount * ref.toRef[b.currency]! - a.amount * ref.toRef[a.currency]!).map((t) => t.currency);
  } else if (ref?.preferred && totals.some((t) => t.currency === ref.preferred)) {
    order = [ref.preferred, ...totals.filter((t) => t.currency !== ref.preferred).sort(byCount).map((t) => t.currency)];
  } else {
    order = [...totals].sort(byCount).map((t) => t.currency);
  }
  return { currency: order[0] ?? null, others: order.slice(1) };
}
