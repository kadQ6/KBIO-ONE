import { describe, expect, it } from "vitest";
import { OPPORTUNITY_STAGES, OPPORTUNITY_TRANSITIONS } from "./business";
import { buildComparison, lineNet, negotiationDraft, normalizeRef, proposeMatches, similarity, type Match, type QuoteLine, type Requirement } from "./comparison";
import { lineCosting, proposalTotals } from "./costing";

const req = (id: string, ref: string | null, designation: string, quantity = 1): Requirement => ({ id, lot: "1", line_no: Number(id.slice(1)), reference: ref, designation, quantity, unit: "u" });
const line = (id: string, quote_id: string, ref: string | null, designation: string, unit_price: number, quantity = 1, extra: Partial<QuoteLine> = {}): QuoteLine =>
  ({ id, quote_id, line_no: 1, reference: ref, designation, quantity, unit: "u", unit_price, discount_pct: 0, tax_pct: 0, is_option: false, is_accessory: false, ...extra });

describe("workflow opportunité", () => {
  it("couvre tous les stades et 'gagné' est terminal", () => {
    expect(Object.keys(OPPORTUNITY_TRANSITIONS).sort()).toEqual([...OPPORTUNITY_STAGES].sort());
    expect(OPPORTUNITY_TRANSITIONS.gagne).toEqual([]);
  });
});

describe("rapprochement", () => {
  it("normalise les références", () => {
    expect(normalizeRef(" ab-12/3 ")).toBe("AB123");
    expect(normalizeRef("-")).toBeNull();
  });
  it("similarité de désignation", () => {
    expect(similarity("Moniteur multiparamétrique patient", "Moniteur patient multiparamétrique 12 pouces")).toBeGreaterThan(0.5);
    expect(similarity("Pousse-seringue", "Concentrateur oxygène")).toBe(0);
  });
  it("référence exacte validée d'office, sinon suggestion non validée", () => {
    const reqs = [req("r1", "MON-01", "Moniteur patient"), req("r2", null, "Pousse seringue électrique")];
    const lines = [line("l1", "q1", "mon01", "Monitor", 10), line("l2", "q1", null, "Pousse-seringue électrique double", 5), line("l3", "q1", null, "Câble secteur", 1)];
    const m = proposeMatches(reqs, lines, []);
    expect(m).toEqual([
      { requirement_id: "r1", quote_line_id: "l1", method: "reference", score: 1, validated: true },
      expect.objectContaining({ requirement_id: "r2", quote_line_id: "l2", method: "suggestion", validated: false }),
    ]);
  });
});

describe("comparaison", () => {
  const reqs = [req("r1", "A", "Article A", 2), req("r2", "B", "Article B", 1)];
  const quotes = [
    { id: "q1", supplier_name: "F1", currency: "EUR", quote_date: "2026-12-01" },
    { id: "q2", supplier_name: "F2", currency: "USD", quote_date: "2026-12-01" },
  ];
  const lines = [
    line("a1", "q1", "A", "Article A", 100, 2), line("b1", "q1", "B", "Article B", 50, 1),
    line("a2", "q2", "A", "Article A", 100, 2, { discount_pct: 10 }), line("x2", "q2", null, "Option extension", 30, 1, { is_option: true }),
  ];
  const matches: Match[] = [
    { requirement_id: "r1", quote_line_id: "a1", method: "reference", score: 1, validated: true },
    { requirement_id: "r2", quote_line_id: "b1", method: "reference", score: 1, validated: true },
    { requirement_id: "r1", quote_line_id: "a2", method: "reference", score: 1, validated: true },
  ];
  const rates = [{ base_currency: "USD", quote_currency: "EUR", rate: "0.9", rate_date: "2026-11-30", source: "test" }];

  it("calcule net, couverture, absents, extras et meilleur prix converti", () => {
    expect(lineNet(lines[2]!).toString()).toBe("180");
    const { rows, summaries } = buildComparison(reqs, quotes, lines, matches, "EUR", rates, "2026-12-04");
    const [s1, s2] = summaries;
    expect(s1!.totalConverted!.toString()).toBe("250");
    expect(s2!.totalNet.toString()).toBe("180");
    expect(s2!.totalConverted!.toString()).toBe("162");
    expect(s2!.missing.map((r) => r.id)).toEqual(["r2"]);
    expect(s2!.extras.map((l) => l.id)).toEqual(["x2"]);
    expect(rows[0]!.bestQuoteId).toBe("q2");
    expect(rows[1]!.bestQuoteId).toBe("q1");
  });

  it("sans taux, pas de total converti", () => {
    const { summaries } = buildComparison(reqs, quotes, lines, matches, "EUR", [], "2026-12-04");
    expect(summaries[1]!.totalConverted).toBeNull();
    expect(summaries[0]!.totalConverted!.toString()).toBe("250");
  });

  it("détecte les doublons et produit un brouillon de négociation", () => {
    const dup = [...matches, { requirement_id: "r1", quote_line_id: "b1", method: "manuel" as const, score: null, validated: true }].filter((m) => !(m.quote_line_id === "b1" && m.requirement_id === "r2"));
    const { rows, summaries } = buildComparison(reqs, quotes, lines, dup, "EUR", rates, "2026-12-04");
    expect(summaries[0]!.duplicates.map((r) => r.id)).toEqual(["r1"]);
    const txt = negotiationDraft(summaries[1]!, rows, "Projet X");
    expect(txt).toContain("Article B");
  });
});

describe("chiffrage", () => {
  it("coût rendu, prix par marge sur vente, totaux et taux de marge", () => {
    const l = { quantity: 2, unit_purchase: 100, fx_rate: 1, freight_pct: 10, customs_pct: 5, margin_pct: 20 };
    const c = lineCosting(l);
    expect(c.landedUnit.toString()).toBe("115");
    expect(c.priceUnit.toString()).toBe("143.75");
    const t = proposalTotals({ currency: "EUR", mobilisation_cost: 100, personnel_cost: 0, other_cost: 0, risk_pct: 0 }, [l]);
    expect(t.totalCost.toString()).toBe("330");
    expect(t.totalPrice.toString()).toBe("387.5");
    expect(t.marginRate!.toDecimalPlaces(4).toString()).toBe("0.1484");
  });
  it("taux de marge nul si prix nul", () => {
    expect(proposalTotals({ currency: "EUR", mobilisation_cost: 0, personnel_cost: 0, other_cost: 0, risk_pct: 0 }, []).marginRate).toBeNull();
  });
});
