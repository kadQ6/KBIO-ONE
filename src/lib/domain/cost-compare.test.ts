import { describe, expect, it } from "vitest";
import { parseAmount, rankCosts } from "./cost-compare";

describe("comparateur d'achats", () => {
  it("additionne acquisition, transport et options, classe et calcule les écarts", () => {
    const r = rankCosts([
      { id: "a", acquisition: 10000, transport: 800, options: 0, rate: 1 },
      { id: "b", acquisition: 9500, transport: 1200, options: 300, rate: 1 },
    ]);
    expect(r[0]).toMatchObject({ total: 10800, best: true, gap: 0, gapPct: 0 });
    expect(r[1]).toMatchObject({ total: 11000, best: false, gap: 200, gapPct: 1.9 });
  });
  it("convertit dans la devise de comparaison et ne classe pas un devis sans taux", () => {
    const r = rankCosts([
      { id: "eur", acquisition: 1000, transport: 0, options: 0, rate: 177.72 },
      { id: "djf", acquisition: 170000, transport: 0, options: 0, rate: 1 },
      { id: "usd", acquisition: 900, transport: 0, options: 0, rate: null },
    ]);
    expect(r[1]!.best).toBe(true);
    expect(r[0]!.gap).toBe(7720);
    expect(r[2]).toMatchObject({ converted: null, gap: null, best: false });
  });
  it("lit les montants saisis à la française", () => {
    expect(parseAmount("1 234,50")).toBe(1234.5);
    expect(parseAmount("")).toBe(0);
    expect(parseAmount("-5")).toBeNull();
    expect(parseAmount("12,345")).toBeNull();
  });
  it("calcul décimal exact : 0,10 + 0,20 = 0,30 ; égalité de deux offres reconnue", () => {
    const r = rankCosts([
      { id: "a", acquisition: 0.1, transport: 0.2, options: 0, rate: 3 },
      { id: "b", acquisition: 0.3, transport: 0, options: 0, rate: 3 },
    ]);
    expect(r.map((x) => [x.total, x.converted, x.best, x.gap])).toEqual([[0.3, 0.9, true, 0], [0.3, 0.9, true, 0]]);
  });
});

describe("comparateur 4 dimensions (2026-12-11)", () => {
  it("douane incluse dans le coût rendu ; coût global 5 ans avec maintenance hors garantie", async () => {
    const { rankCosts, lifecycleCost } = await import("./cost-compare");
    const [a] = rankCosts([{ id: "a", acquisition: 1000, transport: 100, customs: 50, options: 0, rate: 2 }]);
    expect(a!.total).toBe(1150);
    expect(a!.converted).toBe(2300);
    const l = lifecycleCost({ converted: 2300, rate: 2, warrantyMonths: 24, consumablesAnnual: 10, maintenanceAnnual: 100 })!;
    expect(l).toMatchObject({ consumables: 100, maintenance: 600, paidYears: 3, total: 3000, incomplete: false });
    expect(lifecycleCost({ converted: 100, rate: 1, warrantyMonths: 120, consumablesAnnual: null, maintenanceAnnual: 50 })).toMatchObject({ maintenance: 0, incomplete: true });
    expect(lifecycleCost({ converted: null, rate: null, warrantyMonths: null, consumablesAnnual: 1, maintenanceAnnual: 1 })).toBeNull();
  });
});
