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

describe("tableau de bord Aujourd'hui", () => {
  it("semaine, mois et fenêtres de dates", async () => {
    const { weekStart, addDays, monthBounds, lastMonths } = await import("./today");
    expect(weekStart("2026-12-08")).toBe("2026-12-07"); // mardi → lundi
    expect(weekStart("2026-12-13")).toBe("2026-12-07"); // dimanche → lundi précédent
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(monthBounds("2026-03-31")).toEqual({ monthStart: "2026-03-01", prevStart: "2026-02-01", prevSameDay: "2026-02-28", sixStart: "2025-10-01" });
    expect(lastMonths("2026-02-15")).toEqual(["2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"]);
  });
  it("tendance, ancienneté des créances, devise principale sans mélange", async () => {
    const { trendPct, agingBucket, mainCurrency } = await import("./today");
    expect(trendPct(114, 100)).toBe(14);
    expect(trendPct(50, 0)).toBeNull();
    expect([1, 30, 31, 60, 61, 90, 91].map(agingBucket)).toEqual([0, 0, 1, 1, 2, 2, 3]);
    const rows = [{ currency: "EUR", amount: 6200 }, { currency: "DJF", amount: 69200 }, { currency: "EUR", amount: 1 }];
    // Sans référence : jamais le plus gros montant brut ; la devise la plus fréquente
    expect(mainCurrency(rows)).toEqual({ currency: "EUR", others: ["DJF"] });
    // Devise préférée de l'entité
    expect(mainCurrency(rows, { preferred: "DJF", toRef: { DJF: 1 } })).toEqual({ currency: "DJF", others: ["EUR"] });
    // Taux connus pour toutes les devises : comparaison des montants convertis (69 200 DJF ≈ 365 €)
    expect(mainCurrency(rows, { preferred: "DJF", toRef: { DJF: 1, EUR: 190 } })).toEqual({ currency: "EUR", others: ["DJF"] });
    expect(mainCurrency([])).toEqual({ currency: null, others: [] });
  });
});

describe("date du jour par fuseau", () => {
  it("00 h 30 à Djibouti = 21 h 30 UTC la veille : le jour local est retenu", async () => {
    const { isoDayIn } = await import("./today");
    const now = new Date("2026-12-09T21:30:00Z");
    expect(isoDayIn("Africa/Djibouti", now)).toBe("2026-12-10");
    expect(isoDayIn("Europe/Paris", now)).toBe("2026-12-09");
    expect(isoDayIn("UTC", now)).toBe("2026-12-09");
  });
});
