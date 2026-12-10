import { describe, expect, it } from "vitest";
import { loadByMonth, missionConflicts, monthAvailability, monthEnd, overlapDays, monthsBetween, projectHrCost, rateAt, rateTotal } from "./hr";
import { projectFinance } from "./finance";

describe("RH — calculs", () => {
  it("mois d'une période, fin de mois, limite", () => {
    expect(monthsBetween("2026-11-01", "2027-02-15")).toEqual(["2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01"]);
    expect(monthsBetween("2026-03", "2026-02")).toEqual([]);
    expect(monthsBetween("2020-01", "2030-01")).toEqual([]);
    expect(monthEnd("2028-02-01")).toBe("2028-02-29");
  });

  it("coût mensuel en vigueur et charge par mois", () => {
    const rates = [
      { effective_from: "2026-01-01", currency: "EUR", gross_salary: "3000", employer_charges: "1300", other_costs: "0" },
      { effective_from: "2026-07-01", currency: "EUR", gross_salary: "3200", employer_charges: "1400", other_costs: "100" },
    ];
    expect(rateAt(rates, "2025-12-01")).toBeNull();
    expect(rateTotal(rateAt(rates, "2026-06-01")!).toString()).toBe("4300");
    expect(rateTotal(rateAt(rates, "2026-09-01")!).toString()).toBe("4700");
    expect(loadByMonth([{ month: "2026-01-01", percent: "50" }, { month: "2026-01-01", percent: "30" }]).get("2026-01-01")!.toString()).toBe("80");
  });

  it("coût projet : conversion datée, engagé / réalisé, hors finance, taux manquant signalé", () => {
    const rates = [{ base_currency: "EUR", quote_currency: "DJF", rate: "195", rate_date: "2026-01-01", source: "BCD" }];
    const r = projectHrCost([
      { month: "2026-10-01", currency: "EUR", counted: true, amount: "1000", unpriced: 0, fte: "0.5" },
      { month: "2027-01-01", currency: "EUR", counted: true, amount: "1000", unpriced: 1, fte: "1" },
      { month: "2026-10-01", currency: "EUR", counted: false, amount: "500", unpriced: 0 },
      { month: "2026-10-01", currency: "USD", counted: true, amount: "100", unpriced: 0 },
    ], "DJF", rates, "2026-12-05");
    expect(r.committed.toString()).toBe("390000");
    expect(r.incurred.toString()).toBe("195000");
    expect(r.excluded.toString()).toBe("97500");
    expect(r.unpriced).toBe(1);
    expect(r.missingFx).toEqual(["USD→DJF"]);
    expect(r.byMonth.get("2027-01-01")!.toString()).toBe("195000");
    expect([r.fte.toString(), r.fteIncurred.toString()]).toEqual(["1.5", "0.5"]);
  });

  it("rôle sans accès aux coûts : montants à zéro, seule la charge en mois-ETP est comptée", () => {
    const r = projectHrCost([{ month: "2026-10-01", currency: null, counted: true, amount: "0", unpriced: 0, fte: "0.25" }], "DJF", [], "2026-12-05");
    expect([r.committed.toString(), r.incurred.toString(), r.unpriced, r.fte.toString()]).toEqual(["0", "0", 0, "0.25"]);
  });

  it("finance projet : le coût RH s'ajoute à l'engagé et à l'encouru", () => {
    const f = projectFinance({ currency: "EUR", today: "2026-12-05", contracts: ["10000"], budget: "8000", pos: [], invoices: [], expenses: [], allocations: [],
      hr: { committed: "6000", incurred: "2000" } });
    expect(f.committed.toString()).toBe("6000");
    expect(f.incurred.toString()).toBe("2000");
    expect(f.hrCommitted.toString()).toBe("6000");
    expect(f.estimatedFinalCost.toString()).toBe("8000");
  });

  it("disponibilités : jours communs, absences et missions du mois, conflits", () => {
    expect(overlapDays({ start_on: "2026-12-28", end_on: "2027-01-03" }, { start_on: "2027-01-01", end_on: "2027-01-31" })).toBe(3);
    expect(overlapDays({ start_on: "2026-12-01", end_on: "2026-12-02" }, { start_on: "2026-12-03", end_on: "2026-12-04" })).toBe(0);
    const a = monthAvailability("2027-02-01", [{ start_on: "2027-01-25", end_on: "2027-02-05" }],
      [{ start_on: "2027-02-10", end_on: "2027-02-14", status: "confirmee" }, { start_on: "2027-02-20", end_on: "2027-02-21", status: "annulee" }], "60");
    expect([a.days, a.absent, a.mission, a.free.toString()]).toEqual([28, 5, 5, "40"]);
    const ms = [{ id: "m1", start_on: "2027-02-03", end_on: "2027-02-08", status: "prevue" }, { id: "m2", start_on: "2027-02-03", end_on: "2027-02-08", status: "annulee" }];
    expect(missionConflicts(ms, [{ start_on: "2027-02-05", end_on: "2027-02-05" }]).map((m) => m.id)).toEqual(["m1"]);
  });
});
