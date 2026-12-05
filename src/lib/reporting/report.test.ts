import { describe, expect, it } from "vitest";
import { buildReport, reportSources, type ReportInput } from "./report";

const base: ReportInput = {
  project: { id: "p", code: "KFR-2026-001", title: "Bloc", status: "actif", manager: "Chef" },
  activities: [
    { id: "a1", kind: "decision", occurred_on: "2026-12-02", title: "Choix fournisseur", body: "Décision : fournisseur A" },
    { id: "a2", kind: "note", occurred_on: "2026-12-03", title: null, body: "Visite chantier" },
    { id: "a0", kind: "note", occurred_on: "2026-10-01", title: "Ancien", body: "hors période" },
  ],
  actions: [
    { id: "x1", title: "Relancer", status: "a_faire", priority: 1, due_date: "2026-12-01", owner: "Amina", created_at: "2026-12-02T10:00:00Z", completed_at: null, source_activity_id: "a2" },
    { id: "x2", title: "Commander", status: "faite", priority: 2, due_date: null, owner: null, created_at: "2026-11-01T10:00:00Z", completed_at: "2026-12-04T09:00:00Z", source_activity_id: null },
    { id: "x3", title: "Sans date", status: "en_cours", priority: 3, due_date: null, owner: null, created_at: "2026-11-01T10:00:00Z", completed_at: null, source_activity_id: null },
  ],
  risks: [{ id: "r1", title: "Retard livraison", status: "ouvert", criticity: 16, mitigation: null, owner: null, created_at: "2026-12-03T08:00:00Z", source_activity_id: "a2" }],
  reservations: [{ id: "v1", title: "Prise manquante", status: "ouverte", is_blocking: true, created_at: "2026-12-01T08:00:00Z" }],
  milestones: [{ id: "m1", title: "Réception", status: "prevu", due_date: "2026-12-20" }, { id: "m2", title: "Livraison", status: "prevu", due_date: "2026-11-30" }],
};

describe("rapport projet sourcé", () => {
  const r = buildReport(base, { start: "2026-11-28", end: "2026-12-05" }, "2026-12-05", new Date("2026-12-05T12:00:00Z"));
  it("chiffres recalculés de façon déterministe", () => {
    expect(r.figures).toEqual({ journal: 2, decisions: 1, actionsOpen: 2, actionsOverdue: 1, actionsDone: 1, actionsNew: 1,
      risksOpen: 1, risksCritical: 1, reservationsBlocking: 1, milestonesLate: 1, milestonesNext: 1 });
  });
  it("chaque élément cite sa source datée ; action et risque liés à l'entrée de journal", () => {
    const sec = Object.fromEntries(r.sections.map((s) => [s.key, s.items]));
    expect(sec.decisions![0]!.ref).toEqual({ kind: "activity", id: "a1", date: "2026-12-02", label: "Choix fournisseur" });
    expect(sec.overdue![0]!.ref).toMatchObject({ kind: "action", id: "x1", date: "2026-12-01" });
    expect(sec.overdue![0]!.links![0]!.id).toBe("a2");
    expect(sec.risks![0]!.links![0]!.id).toBe("a2");
    expect(sec.journal!.map((i) => i.ref.id)).toEqual(["a2"]);
    expect(reportSources(r).map((s) => `${s.kind}:${s.id}`).sort()).toEqual(["action:x1", "action:x2", "activity:a1", "activity:a2", "milestone:m1", "milestone:m2", "reservation:v1", "risk:r1"]);
  });
  it("données manquantes signalées", () => {
    expect(r.missing).toEqual([{ key: "actionsNoOwner", n: 1 }, { key: "actionsNoDate", n: 1 }, { key: "risksNoMitigation", n: 1 }]);
    const empty = buildReport({ ...base, activities: [], milestones: [], project: { ...base.project, manager: null } }, { start: "2026-12-01", end: "2026-12-05" }, "2026-12-05");
    expect(empty.missing.map((m) => m.key)).toEqual(expect.arrayContaining(["noJournal", "noMilestones", "noManager"]));
  });
});
