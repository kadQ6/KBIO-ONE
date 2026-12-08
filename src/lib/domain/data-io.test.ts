import { describe, expect, it } from "vitest";
import { autoMap, detectHeaderRow, matchOption, matchReference, norm, parseBool, parseDate, parseList, parseNumber, toCsv } from "./data-io";

const fields = [{ name: "name", labels: ["Nom"] }, { name: "country", labels: ["Pays (ISO)", "Pays"] }, { name: "email", labels: ["E-mail"] }];

describe("import / export de données", () => {
  it("normalise les en-têtes", () => {
    expect(norm("  Pays (ISO) ")).toBe("pays iso");
    expect(norm("Échéance")).toBe("echeance");
  });
  it("associe colonnes et champs par nom ou libellé, une colonne une seule fois", () => {
    expect(autoMap(["E-mail", "NOM", "Pays", "Autre"], fields)).toEqual({ email: 0, name: 1, country: 2 });
    expect(autoMap(["Nom", "Nom"], fields)).toEqual({ name: 0 });
  });
  it("trouve la ligne d'en-tête sous un titre", () => {
    expect(detectHeaderRow([["Export du 08/12"], [], ["Nom", "Pays", "E-mail"], ["A", "FR", "a@b.c"]], fields)).toBe(2);
  });
  it("lit les nombres français et anglais", () => {
    expect(parseNumber("1 234,56")).toBe(1234.56);
    expect(parseNumber("1,234.56")).toBe(1234.56);
    expect(parseNumber("1.234,5 €")).toBe(1234.5);
    expect(parseNumber("12 %")).toBe(12);
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("abc")).toBeNaN();
  });
  it("lit les dates usuelles et refuse les dates impossibles", () => {
    expect(parseDate("2026-12-08")).toBe("2026-12-08");
    expect(parseDate("08/12/2026")).toBe("2026-12-08");
    expect(parseDate("8.12.26")).toBe("2026-12-08");
    expect(parseDate(46364)).toBe("2026-12-08");
    expect(parseDate("31/02/2026")).toBe("");
    expect(parseDate(null)).toBeNull();
  });
  it("lit booléens et listes", () => {
    expect(parseBool("Oui")).toBe(true);
    expect(parseBool("non")).toBe(false);
    expect(parseBool("peut-être")).toBeNull();
    expect(parseList("hopital; fournisseur,ong")).toEqual(["hopital", "fournisseur", "ong"]);
  });
  it("reconnaît une valeur de liste par code ou libellé", () => {
    const o = [{ value: "a_faire", label: "À faire" }, { value: "faite", label: "Faite" }];
    expect(matchOption("à faire", o)).toBe("a_faire");
    expect(matchOption("FAITE", o)).toBe("faite");
    expect(matchOption("autre", o)).toBeNull();
  });
  it("résout une référence par libellé complet ou partie, refuse l'ambiguïté", () => {
    const p = [{ value: "1", label: "DEMO-01 — Bloc opératoire" }, { value: "2", label: "DEMO-02 — Bloc opératoire" }];
    expect(matchReference("demo-01", p)).toBe("1");
    expect(matchReference("DEMO-02 — Bloc opératoire", p)).toBe("2");
    expect(matchReference("Bloc opératoire", p)).toBeNull();
    expect(matchReference("1", p)).toBe("1");
  });
  it("produit un CSV pour Excel français", () => {
    const csv = toCsv(["Nom", "Montant"], [["A;B", 12.5], ['Dit "x"', null]]);
    expect(csv.startsWith("﻿Nom;Montant\r\n")).toBe(true);
    expect(csv).toContain('"A;B";12,5');
    expect(csv).toContain('"Dit ""x""";');
  });
});
