import { describe, expect, it } from "vitest";
import { invoiceSummary, opportunitySummary, sumByCurrency } from "./organization";

describe("fiche organisation", () => {
  it("pipeline pondéré par devise, ouvertes seulement", () => {
    const s = opportunitySummary([
      { stage: "qualifie", currency: "EUR", estimated_amount: "100000", probability: 30 },
      { stage: "negociation", currency: "EUR", estimated_amount: "0.10", probability: 100 },
      { stage: "chiffrage", currency: "DJF", estimated_amount: "1000000", probability: null },
      { stage: "gagne", currency: "EUR", estimated_amount: "999", probability: 100 },
      { stage: "perdu", currency: "EUR", estimated_amount: "5", probability: 10 },
      { stage: "abandonne", currency: null, estimated_amount: null, probability: null },
    ]);
    expect(s).toEqual({ open: 3, won: 1, lost: 2, weighted: [{ currency: "DJF", amount: "0.00" }, { currency: "EUR", amount: "30000.10" }] });
  });

  it("pièces ouvertes : soldées ignorées, retard selon la date du jour", () => {
    const s = invoiceSummary([
      { direction: "client", currency: "EUR", open: "100.10", due_date: "2026-12-09" },
      { direction: "client", currency: "EUR", open: "0.20", due_date: "2026-12-10" },
      { direction: "client", currency: "EUR", open: "0", due_date: "2026-01-01" },
      { direction: "fournisseur", currency: "DJF", open: "5000", due_date: null },
    ], "2026-12-10");
    expect(s.receivable).toEqual({ count: 2, total: [{ currency: "EUR", amount: "100.30" }], late: 1, lateTotal: [{ currency: "EUR", amount: "100.10" }] });
    expect(s.payable).toEqual({ count: 1, total: [{ currency: "DJF", amount: "5000.00" }], late: 0, lateTotal: [] });
  });

  it("somme par devise sans mélange", () => {
    expect(sumByCurrency([{ c: "USD", a: "1" }, { c: "EUR", a: "2" }, { c: "USD", a: "0.5" }], (r) => r.c, (r) => r.a))
      .toEqual([{ currency: "EUR", amount: "2.00" }, { currency: "USD", amount: "1.50" }]);
  });
});
