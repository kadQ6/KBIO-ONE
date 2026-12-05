import { describe, expect, it } from "vitest";
import { DEFAULT_TARGETS, allocateCosts, computeExtraKpis, modelKey, WORKSHOP_TRANSITIONS, weightedCost, workshopKpis, addMonths, checklistProgress, computeKpis, labourOf, toolUsable, toolValidity, downtimeHours, isLate, natureOf, periodOf, planOccurrences, planningRow, type WoLite } from "./gmao";

const wo = (o: Partial<WoLite>): WoLite => ({ priority: "normale", status: "demande", equipment_down: false, equipment_id: "e", reported_at: new Date("2027-01-10T08:00:00Z"),
  acknowledged_at: null, resolved_at: null, ...o });

describe("planning préventif", () => {
  it("ajoute des mois en bornant la fin de mois", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2027-11-15", 3)).toBe("2028-02-15");
  });
  it("échéances de l'année depuis la prochaine échéance", () => {
    expect(planOccurrences("2027-02-10", 6, 2027)).toEqual(["2027-02-10", "2027-08-10"]);
    expect(planOccurrences("2026-11-01", 3, 2027)).toEqual(["2027-02-01", "2027-05-01", "2027-08-01", "2027-11-01"]);
    expect(planOccurrences("2028-03-01", 12, 2027)).toEqual([]);
  });
  it("grille : réalisé, en retard, prévu", () => {
    const row = planningRow(["2027-02-10", "2027-08-10"], ["2027-05-03"], 2027, "2027-06-01");
    expect(row[1]).toBe("late");
    expect(row[4]).toBe("done");
    expect(row[7]).toBe("planned");
    expect(row.filter(Boolean)).toHaveLength(3);
  });
});

describe("indicateurs", () => {
  const now = new Date("2027-01-31T00:00:00Z");
  it("période : année en cours bornée à maintenant", () => {
    expect(periodOf(2027, now).hours).toBe(30 * 24);
    expect(periodOf(2026, now).hours).toBe(365 * 24);
  });
  it("arrêt borné à la période ; rejet sans arrêt", () => {
    const { start, end } = periodOf(2027, now);
    expect(downtimeHours(wo({ equipment_down: true, reported_at: new Date("2026-12-31T00:00:00Z"), resolved_at: new Date("2027-01-02T00:00:00Z") }), start, end)).toBe(24);
    expect(downtimeHours(wo({ equipment_down: true, status: "rejete" }), start, end)).toBe(0);
  });
  it("retard selon la priorité", () => {
    expect(isLate(wo({ priority: "urgente", reported_at: new Date("2027-01-30T18:00:00Z") }), DEFAULT_TARGETS, now)).toBe(true);
    expect(isLate(wo({ priority: "basse", reported_at: new Date("2027-01-30T18:00:00Z") }), DEFAULT_TARGETS, now)).toBe(false);
    expect(isLate(wo({ status: "resolu", reported_at: new Date("2026-01-01T00:00:00Z") }), DEFAULT_TARGETS, now)).toBe(false);
  });
  it("disponibilité, MTBF, MTTR, délais, préventif", () => {
    const k = computeKpis({
      year: 2027, now, targets: DEFAULT_TARGETS,
      equipment: [{ status: "en_service" }, { status: "en_panne" }, { status: "reforme" }],
      orders: [
        wo({ equipment_down: true, status: "resolu", reported_at: new Date("2027-01-10T00:00:00Z"), acknowledged_at: new Date("2027-01-10T02:00:00Z"), resolved_at: new Date("2027-01-12T00:00:00Z") }),
        wo({ equipment_down: true, status: "en_cours", reported_at: new Date("2027-01-30T00:00:00Z"), acknowledged_at: new Date("2027-01-30T04:00:00Z") }),
      ],
      preventiveDone: 3, preventiveLate: 1,
    });
    expect(k.inServiceBase).toBe(2);
    expect(k.down).toBe(1);
    expect(k.downtimeHours).toBe(72);
    expect(k.availability).toBeCloseTo(1 - 72 / (2 * 720));
    expect(k.failures).toBe(2);
    expect(k.mtbfHours).toBeCloseTo((1440 - 72) / 2);
    expect(k.mttrHours).toBe(48);
    expect(k.responseHours).toBe(3);
    expect(k.withinTargetRate).toBe(1); // 48 h ≤ 72 h (normale)
    expect(k.openOrders).toBe(1);
    expect(k.preventiveRate).toBe(0.75);
  });
  it("sans parc ni demande : indicateurs non calculables (null), jamais inventés", () => {
    const k = computeKpis({ year: 2027, now, targets: DEFAULT_TARGETS, equipment: [], orders: [], preventiveDone: 0, preventiveLate: 0 });
    expect([k.availability, k.mtbfHours, k.mttrHours, k.responseHours, k.withinTargetRate, k.preventiveRate]).toEqual([null, null, null, null, null, null]);
  });
  it("nature d'une intervention", () => {
    expect(natureOf(["preventive"])).toBe("preventif");
    expect(natureOf(["corrective", "controle"])).toBe("correctif");
    expect(natureOf(["formation"])).toBe("autre");
  });
});

describe("référentiels", () => {
  it("validité ECME / outil", () => {
    const e = (due: string | null, status = "disponible") => toolValidity({ kind: "ecme", status, calibration_due_on: due }, "2026-12-05");
    expect(e(null)).toBe("non_etalonne");
    expect(e("2026-12-04")).toBe("expire");
    expect(e("2026-12-05")).toBe("bientot");
    expect(e("2027-01-04")).toBe("bientot");
    expect(e("2027-01-05")).toBe("valide");
    expect(e("2027-06-01", "hors_service")).toBe("indisponible");
    expect(toolValidity({ kind: "outil", status: "disponible", calibration_due_on: null }, "2026-12-05")).toBe("sans_objet");
    expect([e("2026-12-04"), e("2027-06-01"), e(null)].map(toolUsable)).toEqual([false, true, false]);
  });

  it("main-d'œuvre : intervenants au taux du technicien, à défaut de la base ; heures non valorisées", () => {
    expect(labourOf({ duration_hours: 9, workers: [{ hours: 2, rate: 50 }, { hours: 1, rate: null }] }, 40)).toEqual({ hours: 3, cost: 140, unpricedHours: 0 });
    expect(labourOf({ duration_hours: 3, workers: [] }, 40)).toEqual({ hours: 3, cost: 120, unpricedHours: 0 });
    expect(labourOf({ duration_hours: 3, workers: [] }, null)).toEqual({ hours: 3, cost: 0, unpricedHours: 3 });
    expect(checklistProgress([{ required: true, outcome: "ok" }, { required: true, outcome: null }, { required: false, outcome: "nok" }]))
      .toEqual({ total: 3, done: 2, missing: 1, nok: 1 });
  });
});

describe("logistique", () => {
  it("coût moyen pondéré des entrées valorisées", () => {
    expect(weightedCost([{ quantity: 10, unit_cost: 2 }, { quantity: 30, unit_cost: 4 }, { quantity: 5, unit_cost: null }])).toBe(3.5);
    expect(weightedCost([{ quantity: 5, unit_cost: null }])).toBeNull();
  });
  it("atelier : transitions et indicateurs", () => {
    expect(WORKSHOP_TRANSITIONS.entree).toContain("diagnostic");
    expect(WORKSHOP_TRANSITIONS.sorti).toEqual([]);
    const k = workshopKpis([
      { status: "sorti", received_on: "2026-03-01", released_on: "2026-03-11", outcome: "repare" },
      { status: "sorti", received_on: "2026-04-01", released_on: "2026-04-05", outcome: "irreparable" },
      { status: "sorti", received_on: "2025-12-20", released_on: "2025-12-30", outcome: "repare" },
      { status: "attente_pieces", received_on: "2026-11-01", released_on: null, outcome: null },
      { status: "entree", received_on: "2026-12-01", released_on: null, outcome: null },
    ], 2026);
    expect(k).toEqual({ open: 2, waitingParts: 1, released: 2, avgDays: 7, repairRate: 0.5 });
  });
});

describe("documentation et indicateurs complémentaires", () => {
  it("clé modèle : casse, accents et espaces ignorés", () => {
    expect(modelKey(" Mindray ", "BeneVision N12")).toBe(modelKey("MINDRAY", "benevision n12"));
    expect(modelKey("Dräger", null)).toBe("drager|");
  });
  it("taux de panne, part du préventif, backlog, coûts", () => {
    const k = computeExtraKpis({
      failures: 6, tracked: 4, periodHours: 8760 / 2,
      interventions: [{ types: ["preventive"], hours: 2 }, { types: ["preventive", "controle"], hours: 1 }, { types: ["corrective"], hours: 4 }, { types: ["formation"], hours: 3 }],
      openOrders: 2, openWorkshop: 1, preventiveLate: 3, totalCost: 2000, parcValue: 40000,
    });
    expect(k).toEqual({ failureRate: 3, preventiveShare: 2 / 3, preventiveCount: 2, correctiveCount: 1, preventiveHours: 3, correctiveHours: 4,
      backlog: 6, costPerEquipment: 500, costToValue: 0.05 });
    expect(computeExtraKpis({ failures: 0, tracked: 0, periodHours: 0, interventions: [], openOrders: 0, openWorkshop: 0, preventiveLate: 0, totalCost: 0, parcValue: 0 }))
      .toMatchObject({ failureRate: null, preventiveShare: null, costPerEquipment: null, costToValue: null });
  });
  it("répartition des coûts par équipement", () => {
    const r = allocateCosts([{ equipmentIds: ["a", "b"], amount: 100 }, { equipmentIds: ["a"], amount: 30 }, { equipmentIds: [], amount: 7 }]);
    expect(Object.fromEntries(r.byEquipment)).toEqual({ a: 80, b: 50 });
    expect(r.unallocated).toBe(7);
  });
});
