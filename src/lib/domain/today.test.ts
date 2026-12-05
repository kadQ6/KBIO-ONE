import { describe, expect, it } from "vitest";
import { prioritize, scoreAction } from "./today";

const T = "2026-12-04";
describe("priorisation Aujourd'hui", () => {
  it("le retard passe avant l'échéance du jour, explique le motif", () => {
    const r = prioritize([
      { id: "a", status: "a_faire", priority: 3, due_date: "2026-12-04" },
      { id: "b", status: "a_faire", priority: 3, due_date: "2026-12-01" },
      { id: "c", status: "a_faire", priority: 4, due_date: null },
    ], T);
    expect(r.map((x) => x.id)).toEqual(["b", "a", "c"]);
    expect(r[0]!.reasons).toEqual([{ key: "overdue", days: 3 }]);
  });
  it("bloquée et critique cumulent", () => {
    const s = scoreAction({ status: "bloquee", priority: 1, due_date: "2026-12-10" }, T);
    expect(s.reasons.map((r) => r.key)).toEqual(["blocked", "dueSoon", "critical"]);
    expect(s.score).toBeGreaterThan(scoreAction({ status: "a_faire", priority: 1, due_date: "2026-12-04" }, T).score);
  });
  it("limite le nombre de résultats", () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ status: "a_faire", priority: 3, due_date: null, i }));
    expect(prioritize(items, T, 10)).toHaveLength(10);
  });
});

import { projectHealth, totalsByCurrency } from "./today";
describe("portefeuille et finances Aujourd'hui", () => {
  it("santé : réserve bloquante ou suspension = critique ; retard ou risque = vigilance", () => {
    expect(projectHealth({ status: "actif", blocking: 1, late_ms: 0, crit_risks: 0 })).toBe("critique");
    expect(projectHealth({ status: "suspendu", blocking: 0, late_ms: 0, crit_risks: 0 })).toBe("critique");
    expect(projectHealth({ status: "actif", blocking: 0, late_ms: 2, crit_risks: 0 })).toBe("vigilance");
    expect(projectHealth({ status: "actif", blocking: 0, late_ms: 0, crit_risks: 1 })).toBe("vigilance");
    expect(projectHealth({ status: "preparation", blocking: 0, late_ms: 0, crit_risks: 0 })).toBe("ok");
  });
  it("totaux par devise sans mélange", () => {
    expect(totalsByCurrency([{ currency: "EUR", amount: 100 }, { currency: "DJF", amount: 50000 }, { currency: "EUR", amount: 50.5 }]))
      .toEqual([{ currency: "DJF", amount: 50000 }, { currency: "EUR", amount: 150.5 }]);
  });
});
