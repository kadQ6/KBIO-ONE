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
