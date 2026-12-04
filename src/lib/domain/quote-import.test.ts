import { describe, expect, it } from "vitest";
import { detectMapping, parseRows } from "./quote-import";

const rows = [
  ["DEVIS N° 2026-118", null, null, null, null],
  ["Fournisseur Démo", null, null, null, null],
  ["Réf.", "Désignation", "Qté", "PU HT", "Total HT"],
  ["MON-01", "Moniteur patient", "2", "1 200,00", "2 400,00"],
  ["", "Accessoire : brassard adulte", 4, 25, 100],
  ["OPT-9", "Option extension de garantie", 1, "", "300"],
  ["", "Sous-total", "", "", "2 800,00"],
  ["PS-2", "Pousse-seringue", 3, "500", "1000"],
];

describe("import devis", () => {
  it("détecte l'en-tête et les colonnes", () => {
    const { headerRow, mapping } = detectMapping(rows);
    expect(headerRow).toBe(2);
    expect(mapping).toMatchObject({ reference: 0, designation: 1, quantity: 2, unit_price: 3, total: 4 });
  });
  it("parse avec provenance, options, accessoires, PU déduit et incohérences", () => {
    const { headerRow, mapping } = detectMapping(rows);
    const lines = parseRows(rows, headerRow, mapping, { sheet: "Feuil1", file: "devis.xlsx" });
    expect(lines.map((l) => l.designation)).toEqual(["Moniteur patient", "Accessoire : brassard adulte", "Option extension de garantie", "Pousse-seringue"]);
    expect(lines[0]).toMatchObject({ reference: "MON-01", quantity: "2", unit_price: "1200", confidence: 1, provenance: { sheet: "Feuil1", row: 4, file: "devis.xlsx" } });
    expect(lines[1]!.is_accessory).toBe(true);
    expect(lines[2]).toMatchObject({ is_option: true, unit_price: "300", warnings: ["unitPriceDerived"] });
    expect(lines[3]!.warnings).toContain("totalMismatch");
    expect(lines[3]!.confidence).toBeLessThan(1);
  });

  it("préfère le synonyme le plus spécifique (Unit price ≠ unité)", () => {
    const { mapping } = detectMapping([["Ref", "Description", "Qty", "Unit", "Unit price", "Amount"]]);
    expect(mapping).toEqual({ reference: 0, designation: 1, quantity: 2, unit: 3, unit_price: 4, total: 5 });
  });
});
