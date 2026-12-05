/**
 * Rapport projet sourcé : calcul déterministe (aucune IA). Chaque élément cite l'enregistrement d'origine
 * (type, identifiant, date) ; les données manquantes sont signalées explicitement, jamais inventées.
 */
import { daysBetween } from "@/lib/domain/today";

export const SOURCE_KINDS = ["activity", "action", "risk", "reservation", "milestone"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export interface SourceRef { kind: SourceKind; id: string; date: string | null; label: string }

export interface ReportInput {
  project: { id: string; code: string; title: string; status: string; manager: string | null };
  activities: { id: string; kind: string; occurred_on: string; title: string | null; body: string }[];
  actions: { id: string; title: string; status: string; priority: number; due_date: string | null; owner: string | null; created_at: string; completed_at: string | null; source_activity_id: string | null }[];
  risks: { id: string; title: string; status: string; criticity: number; mitigation: string | null; owner: string | null; created_at: string; source_activity_id: string | null }[];
  reservations: { id: string; title: string; status: string; is_blocking: boolean; created_at: string }[];
  milestones: { id: string; title: string; status: string; due_date: string }[];
}

export type Missing =
  | { key: "noJournal" } | { key: "noMilestones" } | { key: "actionsNoOwner"; n: number } | { key: "actionsNoDate"; n: number }
  | { key: "risksNoMitigation"; n: number } | { key: "noManager" };

export interface ReportItem { text: string; detail?: string; status?: string; ref: SourceRef; links?: SourceRef[] }
export interface ReportContent {
  v: 1;
  generatedAt: string;
  period: { start: string; end: string };
  today: string;
  project: ReportInput["project"];
  figures: Record<"journal" | "decisions" | "actionsOpen" | "actionsOverdue" | "actionsDone" | "actionsNew" | "risksOpen" | "risksCritical" | "reservationsBlocking" | "milestonesLate" | "milestonesNext", number>;
  sections: { key: "decisions" | "journal" | "overdue" | "done" | "risks" | "reservations" | "milestones"; items: ReportItem[] }[];
  missing: Missing[];
}

export const CRITICAL_RISK = 15;
const inPeriod = (d: string | null, s: string, e: string) => !!d && d.slice(0, 10) >= s && d.slice(0, 10) <= e;
const clip = (s: string, n = 280) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const OPEN_ACTION = new Set(["a_faire", "en_cours", "bloquee"]);

export function buildReport(input: ReportInput, period: { start: string; end: string }, today: string, now = new Date()): ReportContent {
  const { start, end } = period;
  const ref = (kind: SourceKind, id: string, date: string | null, label: string): SourceRef => ({ kind, id, date: date ? date.slice(0, 10) : null, label: clip(label, 120) });
  const actRef = new Map(input.activities.map((a) => [a.id, ref("activity", a.id, a.occurred_on, a.title || a.body)]));

  const journal = input.activities.filter((a) => inPeriod(a.occurred_on, start, end)).sort((x, y) => y.occurred_on.localeCompare(x.occurred_on));
  const decisions = journal.filter((a) => a.kind === "decision");
  const openActions = input.actions.filter((a) => OPEN_ACTION.has(a.status));
  const overdue = openActions.filter((a) => a.due_date && a.due_date < today).sort((x, y) => x.due_date!.localeCompare(y.due_date!));
  const done = input.actions.filter((a) => a.status === "faite" && inPeriod(a.completed_at, start, end));
  const openRisks = input.risks.filter((r) => r.status !== "clos").sort((x, y) => y.criticity - x.criticity);
  const blocking = input.reservations.filter((r) => r.status !== "levee" && r.is_blocking);
  const openMs = input.milestones.filter((m) => !["atteint", "annule"].includes(m.status));
  const lateMs = openMs.filter((m) => m.due_date < today);
  const nextMs = openMs.filter((m) => m.due_date >= today && daysBetween(today, m.due_date) <= 30);
  const linked = (id: string | null) => (id && actRef.has(id) ? [actRef.get(id)!] : undefined);

  const missing: Missing[] = [];
  if (!journal.length) missing.push({ key: "noJournal" });
  if (!input.milestones.length) missing.push({ key: "noMilestones" });
  if (!input.project.manager) missing.push({ key: "noManager" });
  const noOwner = openActions.filter((a) => !a.owner).length; if (noOwner) missing.push({ key: "actionsNoOwner", n: noOwner });
  const noDate = openActions.filter((a) => !a.due_date).length; if (noDate) missing.push({ key: "actionsNoDate", n: noDate });
  const noMit = openRisks.filter((r) => !r.mitigation?.trim()).length; if (noMit) missing.push({ key: "risksNoMitigation", n: noMit });

  return {
    v: 1, generatedAt: now.toISOString(), period, today, project: input.project,
    figures: {
      journal: journal.length, decisions: decisions.length, actionsOpen: openActions.length, actionsOverdue: overdue.length,
      actionsDone: done.length, actionsNew: input.actions.filter((a) => inPeriod(a.created_at, start, end)).length,
      risksOpen: openRisks.length, risksCritical: openRisks.filter((r) => r.criticity >= CRITICAL_RISK).length,
      reservationsBlocking: blocking.length, milestonesLate: lateMs.length, milestonesNext: nextMs.length,
    },
    sections: [
      { key: "decisions", items: decisions.map((a) => ({ text: a.title || clip(a.body, 120), detail: clip(a.body), ref: actRef.get(a.id)! })) },
      { key: "journal", items: journal.filter((a) => a.kind !== "decision").slice(0, 30).map((a) => ({ text: a.title || clip(a.body, 120), detail: clip(a.body), status: a.kind, ref: actRef.get(a.id)! })) },
      { key: "overdue", items: overdue.map((a) => ({ text: a.title, detail: a.owner ?? undefined, status: a.status, ref: ref("action", a.id, a.due_date, a.title), links: linked(a.source_activity_id) })) },
      { key: "done", items: done.map((a) => ({ text: a.title, status: a.status, ref: ref("action", a.id, a.completed_at, a.title), links: linked(a.source_activity_id) })) },
      { key: "risks", items: openRisks.slice(0, 20).map((r) => ({ text: r.title, detail: r.mitigation ? clip(r.mitigation) : undefined, status: String(r.criticity), ref: ref("risk", r.id, r.created_at, r.title), links: linked(r.source_activity_id) })) },
      { key: "reservations", items: blocking.map((r) => ({ text: r.title, status: r.status, ref: ref("reservation", r.id, r.created_at, r.title) })) },
      { key: "milestones", items: [...lateMs, ...nextMs].map((m) => ({ text: m.title, status: m.due_date < today ? "en_retard" : m.status, ref: ref("milestone", m.id, m.due_date, m.title) })) },
    ],
    missing,
  };
}

/** Toutes les sources citées (dédoublonnées), pour l'annexe et le contrôle des citations de l'IA. */
export function reportSources(c: ReportContent): SourceRef[] {
  const m = new Map<string, SourceRef>();
  for (const s of c.sections) for (const it of s.items) for (const r of [it.ref, ...(it.links ?? [])]) m.set(`${r.kind}:${r.id}`, r);
  return [...m.values()];
}

/** Lien vers l'enregistrement cité (résolu sous RLS par /go). */
export const sourceHref = (s: Pick<SourceRef, "kind" | "id">) => `/go/${s.kind}/${s.id}`;
