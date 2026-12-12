import { describe, expect, it } from "vitest";
import { agingKey, cashForecast, financingNeed, hrForecast, offBudget, receivablesAging, receivablesConcentration } from "./forecast";
import { D } from "./money";

const T = "2026-12-11";

describe("cashForecast", () => {
  it("cumule le solde bancaire et les flux datés par tranche, échus à J+30, non datés et > 90 j hors solde", () => {
    const [f] = cashForecast(T, [{ currency: "EUR", amount: "1000" }], [
      { kind: "client", currency: "EUR", amount: "500", due: "2026-12-01" }, // échu → J+30
      { kind: "fournisseur", currency: "EUR", amount: "-800", due: "2027-01-20" }, // J+40 → 60
      { kind: "client", currency: "EUR", amount: "300", due: "2027-03-01" }, // J+80 → 90
      { kind: "client", currency: "EUR", amount: "999", due: "2027-06-01" }, // > 90 j
      { kind: "fournisseur", currency: "EUR", amount: "-50", due: null }, // non daté
    ]);
    expect(f!.balance[30].toString()).toBe("1500");
    expect(f!.balance[60].toString()).toBe("700");
    expect(f!.balance[90].toString()).toBe("1000");
    expect(f!.overdueIn.toString()).toBe("500");
    expect(f!.laterIn.toString()).toBe("999");
    expect(f!.undatedOut.toString()).toBe("-50");
    expect(f!.firstNegative).toBeNull();
  });
  it("ne mélange jamais les devises et signale le premier horizon négatif", () => {
    const r = cashForecast(T, [{ currency: "EUR", amount: "100" }], [
      { kind: "fournisseur", currency: "EUR", amount: "-150", due: "2026-12-20" },
      { kind: "client", currency: "XOF", amount: "5000", due: "2026-12-20" },
    ]);
    const eur = r.find((x) => x.currency === "EUR")!, xof = r.find((x) => x.currency === "XOF")!;
    expect(eur.balance[30].toString()).toBe("-50");
    expect(eur.firstNegative).toBe(30);
    expect(xof.balance[90].toString()).toBe("5000");
    expect(xof.hasBank).toBe(false);
  });
});

describe("ancienneté et concentration", () => {
  it("range les créances par tranche de retard", () => {
    expect(agingKey(T, null)).toBe("noDueDate");
    expect(agingKey(T, "2026-12-11")).toBe("notDue");
    expect(agingKey(T, "2026-12-10")).toBe("d30");
    expect(agingKey(T, "2026-10-01")).toBe("d90");
    expect(agingKey(T, "2026-01-01")).toBe("over90");
    const [eur] = receivablesAging(T, [{ currency: "EUR", due: "2026-12-31", open: "100" }, { currency: "EUR", due: "2026-11-01", open: "50" }, { currency: "EUR", due: null, open: "0" }, { currency: "EUR", due: null, open: "30" }]);
    expect(eur!.noDueDate.toString()).toBe("30");
    expect(eur!.notDue.toString()).toBe("100");
    expect(eur!.d60.toString()).toBe("50");
    expect(eur!.count).toBe(3);
  });
  it("calcule les parts par client et alerte au-delà du seuil", () => {
    const c = receivablesConcentration([
      { orgId: "a", org: "A", open: "600" }, { orgId: "b", org: "B", open: "300" }, { orgId: "a", org: "A", open: "0" }, { orgId: "c", org: "C", open: "100" },
    ], 2);
    expect(c.total.toString()).toBe("1000");
    expect(c.rows.map((r) => [r.org, r.share])).toEqual([["A", 0.6], ["B", 0.3]]);
    expect(c.others).toMatchObject({ share: 0.1, clients: 1 });
    expect(c.alert).toBe(true);
  });
});

describe("besoin de financement, hors budget, RH", () => {
  it("besoin = −(trésorerie + créances − dettes − engagements non encourus)", () => {
    // Commande reçue mais non facturée (1 200 TTC) : décaissement à venir compté (l'ancien calcul l'oubliait)
    const z = { expensesToReimburse: "0", hrCommitted: "0", hrIncurred: "0" };
    const n = financingNeed({ treasury: "-1000", receivableOpen: "200", payableOpen: "300", uninvoicedTtc: "1200", remainingToInvoice: "1500", ...z }, "EUR");
    expect(n.position.toString()).toBe("-2300");
    expect(n.need.toString()).toBe("2300");
    expect(n.coveredByBilling).toBe(false);
    // Notes à rembourser et RH des mois à venir (engagé − encouru) s'ajoutent
    const m = financingNeed({ treasury: "0", receivableOpen: "0", payableOpen: "0", uninvoicedTtc: "0", remainingToInvoice: "0", expensesToReimburse: "100", hrCommitted: "900", hrIncurred: "600" }, "EUR");
    expect(m.need.toString()).toBe("400");
    expect(financingNeed({ treasury: "500", receivableOpen: "0", payableOpen: "0", uninvoicedTtc: "0", remainingToInvoice: "0", ...z }, "EUR").need.toString()).toBe("0");
  });
  it("relève les commandes sans budget validé et les dépassements par catégorie", () => {
    const r = offBudget([
      { projectId: "p1", category: "equipement", committed: "1200", budget: "1000", hasBudget: true },
      { projectId: "p1", category: "transport", committed: "100", budget: "500", hasBudget: true },
      { projectId: "p2", category: null, committed: "300", budget: null, hasBudget: false },
    ]);
    expect(r.map((x) => [x.projectId, x.reason, x.over.toString()])).toEqual([["p2", "noBudget", "300"], ["p1", "overCategory", "200"]]);
  });
  it("additionne les coûts RH des 3 prochains mois par devise", () => {
    const h = hrForecast(T, [
      { currency: "EUR", byMonth: new Map([["2026-12-01", D(100)], ["2027-02-01", D(50)], ["2027-03-01", D(999)]]) },
      { currency: "EUR", byMonth: new Map([["2027-01-01", D(10)]]) },
    ]);
    expect(h.months).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(h.byCurrency[0]!.values.map(String)).toEqual(["100", "10", "50"]);
    expect(h.byCurrency[0]!.total.toString()).toBe("160");
  });
});
