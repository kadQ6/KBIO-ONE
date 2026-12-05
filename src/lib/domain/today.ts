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
