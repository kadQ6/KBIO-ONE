import { describe, expect, it } from "vitest";
import { detectColumns, extractLines, parseNumber, readCsv, readXlsx } from "./quote-sheet";

describe("parseNumber", () => {
  it.each([
    ["1 234,56", "1234.56"], ["1.234,56", "1234.56"], ["1,234.56", "1234.56"], ["€ 1 200", "1200"], ["20 %", "20"],
    ["12,5", "12.5"], ["1,234,567", "1234567"], ["(15,00)", "-15"], ["1 500,00 EUR", "1500"], [42, "42"],
  ])("%s → %s", (input, out) => expect(parseNumber(input)).toBe(out));
  it.each(["", "abc", "1.2.3,4,5", "N/A"])("%s → null", (input) => expect(parseNumber(input)).toBeNull());
});

const CSV = [
  "Fournisseur Démo;;;;;",
  "Devis n° D-42;;;;;",
  "Réf.;Désignation;Qté;Unité;Prix unitaire HT;Montant HT",
  "ECG-12;Électrocardiographe 12 pistes;2;u;1 500,00;3 000,00",
  ";Lot imagerie;;;;",
  "MON-5;Moniteur multiparamètre;3;u;;2 400,00",
  "CAB-1;Câble patient (option);1;u;45,00;45,00",
  "CH-1;Chariot;1;u;300,00;350,00",
  ";Sous-total;;;;5 795,00",
  ";TVA 20 %;;;;1 159,00",
].join("\n");

describe("extraction", () => {
  const rows = readCsv(CSV);
  const det = detectColumns(rows)!;

  it("détecte l'en-tête et les colonnes", () => {
    expect(rows[det.headerIndex]!.row).toBe(3);
    expect(det.mapping).toMatchObject({ reference: 0, designation: 1, quantity: 2, unit: 3, unit_price: 4, total: 5 });
  });

  it("extrait les lignes avec provenance et confiance, ignore titres et totaux", () => {
    const lines = extractLines(rows, det.headerIndex, det.mapping);
    expect(lines.map((l) => l.reference)).toEqual(["ECG-12", "MON-5", "CAB-1", "CH-1"]);
    expect(lines[0]).toMatchObject({ quantity: "2", unit_price: "1500", source_row: 4, confidence: 1 });
    expect(lines[1]).toMatchObject({ unit_price: "800", confidence: 0.6, warnings: ["priceFromTotal"] });
    expect(lines[2]!.is_option).toBe(true);
    expect(lines[3]).toMatchObject({ confidence: 0.4, warnings: ["totalMismatch"] });
    expect(lines[0]!.source_text).toContain("Électrocardiographe");
  });

  it("CSV : guillemets et séparateur virgule", () => {
    const r = readCsv('Description,Qty,Unit price\n"Pump, infusion",2,"1,200.50"\n');
    const d = detectColumns(r)!;
    const l = extractLines(r, d.headerIndex, d.mapping);
    expect(l[0]).toMatchObject({ designation: "Pump, infusion", quantity: "2", unit_price: "1200.5" });
  });

  it("XLSX : lecture des valeurs et des formules", async () => {
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Devis");
    ws.addRow(["Offre fournisseur"]);
    ws.addRow(["Reference", "Description", "Quantity", "Unit price", "Total"]);
    ws.addRow(["OX-1", "Concentrateur oxygène", 4, 950]);
    ws.getCell("E3").value = { formula: "C3*D3", result: 3800 };
    const buf = await wb.xlsx.writeBuffer();
    const rows = await readXlsx(buf as ArrayBuffer);
    const d = detectColumns(rows)!;
    const l = extractLines(rows, d.headerIndex, d.mapping);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ reference: "OX-1", quantity: "4", unit_price: "950", source_row: 3, confidence: 1 });
  });

  it("sans en-tête reconnaissable → null", () => {
    expect(detectColumns(readCsv("a;b\n1;2"))).toBeNull();
  });
});
