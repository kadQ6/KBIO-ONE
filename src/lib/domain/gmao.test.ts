import { describe, expect, it } from "vitest";
import { DEFAULT_TARGETS, addMonths, computeKpis, downtimeHours, isLate, natureOf, periodOf, planOccurrences, planningRow, type WoLite } from "./gmao";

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
