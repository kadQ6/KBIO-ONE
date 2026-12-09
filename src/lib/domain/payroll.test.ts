import { describe, expect, it } from "vitest";
import { splitPayrollByProject } from "./payroll";

describe("splitPayrollByProject", () => {
  it("répartit selon les affectations du mois, le reste hors projet", () => {
    const r = splitPayrollByProject(
      [{ personId: "a", month: "2026-10-01", currency: "EUR", cost: "4000" }],
      [{ personId: "a", month: "2026-10-01", projectId: "p1", percent: "50" }, { personId: "a", month: "2026-10-01", projectId: "p2", percent: "25" },
       { personId: "a", month: "2026-09-01", projectId: "p3", percent: "100" }]);
    const m = Object.fromEntries(r.map((x) => [x.projectId ?? "hors", x.amount.toString()]));
    expect(m).toEqual({ p1: "2000", p2: "1000", hors: "1000" });
  });

  it("cumule plusieurs mois et garde les devises séparées", () => {
    const r = splitPayrollByProject(
      [{ personId: "a", month: "2026-09-01", currency: "EUR", cost: "1000" }, { personId: "a", month: "2026-10-01", currency: "EUR", cost: "1000" },
       { personId: "b", month: "2026-10-01", currency: "DJF", cost: "300000" }],
      [{ personId: "a", month: "2026-09-01", projectId: "p1", percent: "100" }, { personId: "a", month: "2026-10-01", projectId: "p1", percent: "100" }]);
    expect(r.find((x) => x.personId === "a")!.amount.toString()).toBe("2000");
    expect(r.find((x) => x.personId === "b")).toMatchObject({ projectId: null, currency: "DJF" });
  });

  it("arrondi au centime sans perte : la somme des parts égale le coût", () => {
    const r = splitPayrollByProject([{ personId: "a", month: "2026-10-01", currency: "EUR", cost: "100" }],
      [1, 2, 3].map((i) => ({ personId: "a", month: "2026-10-01", projectId: `p${i}`, percent: "33.33" })));
    expect(r.reduce((s, x) => s + Number(x.amount), 0)).toBeCloseTo(100, 2);
  });
});
