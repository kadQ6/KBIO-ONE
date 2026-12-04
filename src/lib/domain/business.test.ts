import { describe, expect, it } from "vitest";
import { OPP_STAGES } from "./enums";
import {
  OPP_TRANSITIONS, buildComparison, canMoveStage, negotiationDraft, proposalTotals, proposeMatches, quoteTotals, similarity, stageReasonRequired,
  type CmpLine, type CmpQuote,
} from "./business";

describe("workflow opportunités", () => {
  it("couvre toutes les étapes ; étapes finales sans sortie", () => {
    expect(Object.keys(OPP_TRANSITIONS).sort()).toEqual([...OPP_STAGES].sort());
    for (const s of ["gagne", "perdu", "abandonne"] as const) expect(OPP_TRANSITIONS[s]).toEqual([]);
  });
  it("Go/No-Go obligatoire avant consultation", () => {
    expect(canMoveStage("qualifie", "consultation")).toBe(false);
    expect(canMoveStage("go_nogo", "consultation")).toBe(true);
    expect(canMoveStage("detecte", "gagne")).toBe(false);
  });
  it("motif requis à la sortie de Go/No-Go, perte et abandon", () => {
    expect(stageReasonRequired("go_nogo", "chiffrage")).toBe(true);
    expect(stageReasonRequired("negociation", "perdu")).toBe(true);
    expect(stageReasonRequired("detecte", "abandonne")).toBe(true);
    expect(stageReasonRequired("offre_envoyee", "gagne")).toBe(false);
  });
});

describe("calculs", () => {
  it("totaux de devis : options exclues, remise, TVA, conversion et coût rendu", () => {
    const t = quoteTotals([
      { quantity: "2", unit_price: "1000", discount_pct: "10", tax_rate_pct: "20" },
      { quantity: "1", unit_price: "199.99", tax_rate_pct: "20" },
      { quantity: "1", unit_price: "500", is_option: true },
    ], { fx_rate: "0.92", freight_amount: "150", customs_rate_pct: "5" });
    expect(t.net).toBe("1999.99");
    expect(t.tax).toBe("400.00");
    expect(t.gross).toBe("2399.99");
    expect(t.options).toBe("500.00");
    expect(t.netRef).toBe("1839.99");
    expect(t.freightRef).toBe("138.00");
    expect(t.customsRef).toBe("92.00");
    expect(t.landedRef).toBe("2069.99");
  });
  it("aucune erreur de flottant (0.1 + 0.2)", () => {
    expect(quoteTotals([{ quantity: "1", unit_price: "0.1" }, { quantity: "1", unit_price: "0.2" }], { fx_rate: 1 }).net).toBe("0.30");
  });
  it("offre : même formule que SQL (cas de la base)", () => {
    const t = proposalTotals([
      { quantity: "2", unit_cost: "1500", fx_rate: "0.92", margin_pct: "25" },
      { quantity: "1", unit_cost: "333.33", fx_rate: "1", margin_pct: "10" },
    ]);
    expect(t).toEqual({ cost: "3093.33", sale: "3816.66", margin: "723.33", marginRate: "19.0" });
    expect(proposalTotals([]).marginRate).toBeNull();
  });
});

describe("rapprochement", () => {
  const reqs = [
    { id: "r1", reference: "ECG-12", designation: "Électrocardiographe 12 pistes" },
    { id: "r2", reference: null, designation: "Moniteur multiparamétrique adulte" },
    { id: "r3", reference: null, designation: "Chariot inox" },
  ];
  const lines = [
    { id: "l1", quote_id: "q1", reference: "ecg 12", designation: "ECG portable" },
    { id: "l2", quote_id: "q1", reference: "MON-5", designation: "Moniteur multiparamètre adulte écran 12''" },
    { id: "l3", quote_id: "q1", reference: null, designation: "Câble patient option", is_option: true },
    { id: "l4", quote_id: "q2", reference: "X", designation: "Moniteurs multiparamétriques adultes" },
  ];
  it("référence normalisée d'abord, puis similarité ; options ignorées ; un besoin par devis", () => {
    const m = proposeMatches(reqs, lines);
    expect(m).toContainEqual({ requirement_id: "r1", quote_line_id: "l1", method: "reference", confidence: 1 });
    expect(m.find((x) => x.quote_line_id === "l2")?.requirement_id).toBe("r2");
    expect(m.find((x) => x.quote_line_id === "l4")?.requirement_id).toBe("r2");
    expect(m.find((x) => x.quote_line_id === "l3")).toBeUndefined();
    expect(m.filter((x) => x.requirement_id === "r3")).toHaveLength(0);
  });
  it("ignore les lignes déjà rattachées", () => {
    expect(proposeMatches(reqs, lines, new Set(["l1", "l2", "l4"]))).toEqual([]);
  });
  it("similarité insensible aux accents et pluriels", () => {
    expect(similarity("Moniteurs multiparamétriques", "moniteur multiparametrique")).toBe(1);
    expect(similarity("", "x")).toBe(0);
  });
});

describe("comparatif", () => {
  const reqs = [
    { id: "r1", line_no: 1, reference: null, designation: "ECG", quantity: "2", unit: "u" },
    { id: "r2", line_no: 2, reference: null, designation: "Moniteur", quantity: "1", unit: "u" },
  ];
  const quotes: CmpQuote[] = [
    { id: "qa", supplier: "A", currency: "EUR", fx_rate: "1", freight_amount: "0", customs_rate_pct: "0", is_variant: false, variant_label: null },
    { id: "qb", supplier: "B", currency: "USD", fx_rate: "0.5", freight_amount: "100", customs_rate_pct: "10", is_variant: false, variant_label: null },
  ];
  const L = (id: string, quote_id: string, quantity: string, unit_price: string, extra: Partial<CmpLine> = {}): CmpLine =>
    ({ id, quote_id, line_no: 1, reference: null, designation: id, quantity, unit: "u", unit_price, is_option: false, is_accessory: false, ...extra });
  const lines = [L("a1", "qa", "2", "1000"), L("a2", "qa", "1", "800"), L("b1", "qb", "2", "1800"), L("b2", "qb", "1", "50", { is_accessory: true })];
  const matches = [
    { requirement_id: "r1", quote_line_id: "a1", status: "valide" as const, method: "manuel", confidence: null },
    { requirement_id: "r2", quote_line_id: "a2", status: "propose" as const, method: "suggestion", confidence: "0.6" },
    { requirement_id: "r1", quote_line_id: "b1", status: "valide" as const, method: "reference", confidence: "1" },
  ];
  const cmp = buildComparison(reqs, quotes, lines, matches);

  it("convertit, désigne le mieux-disant et signale manques et propositions", () => {
    expect(cmp.rows[0]!.cells.qa!.unitRef).toBe("1000.00");
    expect(cmp.rows[0]!.cells.qb!.unitRef).toBe("900.00");
    expect(cmp.rows[0]!.cells.qb!.best).toBe(true);
    expect(cmp.rows[0]!.cells.qa!.best).toBe(false);
    expect(cmp.rows[1]!.cells.qa!.flags).toContain("proposed");
    expect(cmp.rows[1]!.cells.qb!.flags).toEqual(["missing"]);
    expect(cmp.unmatched.qb!.map((l) => l.id)).toEqual(["b2"]);
    expect(cmp.totals.qb).toMatchObject({ coverage: 50, missing: 1, netRef: "1825.00", freightRef: "50.00", customsRef: "182.50", landedRef: "2057.50" });
  });

  it("brouillon de négociation : manques, écarts de prix, hors périmètre", () => {
    const txt = negotiationDraft(cmp, quotes[1]!, "EUR", { opportunity: "OPP-1", consultation: "Lot 1" });
    expect(txt).toContain("Lignes non chiffrées");
    expect(txt).toContain("2. Moniteur");
    expect(txt).toContain("b2 (accessoire)");
    const txtA = negotiationDraft(cmp, quotes[0]!, "EUR", { opportunity: "OPP-1", consultation: "Lot 1" });
    expect(txtA).toContain("+11 %");
  });
});
