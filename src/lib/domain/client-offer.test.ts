import { describe, expect, it } from "vitest";
import { clientOffer } from "./client-offer";
import { proposalTotals } from "./costing";

const line = (n: number, qty: number, purchase: number, margin: number) => ({
  line_no: n, designation: `Ligne ${n}`, unit: "u", quantity: qty, unit_purchase: purchase, fx_rate: 1, freight_pct: 0, customs_pct: 0, margin_pct: margin,
});

describe("offre client", () => {
  it("prix de vente seulement ; prestations = fixes + aléas ; total exact", () => {
    const h = { currency: "EUR", mobilisation_cost: 1000, personnel_cost: 0, other_cost: 0, risk_pct: 5 };
    const lines = [line(1, 3, 100, 20), line(2, 1, 333.33, 10)];
    const o = clientOffer(h, lines);
    expect(o.lines[0]).toEqual({ no: 1, designation: "Ligne 1", quantity: "3", unit: "u", unitPrice: "125.00", total: "375.00" });
    expect(o.lines[1]!.total).toBe("370.37");
    expect(o.total).toBe(proposalTotals(h, lines).totalPrice.toFixed(2));
    expect((Number(o.lines[0]!.total) + Number(o.lines[1]!.total) + Number(o.services)).toFixed(2)).toBe(o.total);
    expect(JSON.stringify(o)).not.toMatch(/unit_purchase|margin|100\b/);
  });
  it("devise sans décimales ; sans fixes : pas de prestations", () => {
    const o = clientOffer({ currency: "XOF", mobilisation_cost: 0, personnel_cost: 0, other_cost: 0, risk_pct: 0 }, [line(1, 2, 1000, 50)]);
    expect(o.lines[0]!.unitPrice).toBe("2000");
    expect(o.services).toBeNull();
    expect(o.total).toBe("4000");
  });
  it("arithmétique vérifiable par le client : PU × quantité = total de ligne ; Σ = total validé", () => {
    // 333,33 / 0,9 = 370,3666… → PU 370,37 ; 3 × 370,37 = 1 111,11 (et non 1 111,10)
    const h = { currency: "EUR", mobilisation_cost: 0.005, personnel_cost: 0, other_cost: 0, risk_pct: 0 };
    const lines = [line(1, 3, 333.33, 10), line(2, 2.5, 99.99, 33)];
    const o = clientOffer(h, lines);
    for (const l of o.lines) expect((Number(l.unitPrice) * Number(l.quantity)).toFixed(2)).toBe(l.total);
    expect(o.lines[0]!.total).toBe("1111.11");
    const sum = o.lines.reduce((s, l) => s + Math.round(Number(l.total) * 100), 0) + Math.round(Number(o.services ?? 0) * 100);
    expect((sum / 100).toFixed(2)).toBe(o.total);
    expect(proposalTotals(h, lines).totalPrice.toFixed(2)).toBe(o.total);
  });
});
