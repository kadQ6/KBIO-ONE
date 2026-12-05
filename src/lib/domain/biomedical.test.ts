import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dedupeKey, detectEquipmentMapping, interventionDraftSchema, mapCriticality, mapStatus, parseEquipmentRows, planState, stableStringify } from "./biomedical";
import { parseLooseDate } from "./tabular";

describe("import de parc", () => {
  const rows = [
    ["[FICTIF] Inventaire CHU"],
    ["N° inventaire", "Désignation", "Marque", "Modèle", "N° de série", "Service", "État", "Criticité", "Mise en service", "Fin de garantie"],
    ["inv-001", "Moniteur multiparamétrique", "Acme", "M1", "SN1", "Réanimation", "En service", "Vitale", "15/03/2022", "2027-03-15"],
    ["", "Pousse-seringue", "Acme", "PS2", "SN2", "Bloc", "HS", "haute", "31/02/2022", ""],
    ["", "Moniteur doublon", "ACME", "m1", "sn1", "Réa", "", "", "", ""],
    ["", "", "", "", "", "", "", "", "", ""],
    ["x y", "Aspirateur", "", "", "", "", "inconnu", "", "", ""],
  ];
  it("détecte l'en-tête et les colonnes", () => {
    const { headerRow, mapping } = detectEquipmentMapping(rows);
    expect(headerRow).toBe(1);
    expect(mapping).toMatchObject({ code: 0, designation: 1, manufacturer: 2, model: 3, serial_number: 4, location: 5, status: 6, criticality: 7, commissioned_on: 8, warranty_end: 9 });
  });
  it("convertit, signale dates invalides, valeurs inconnues et doublons du fichier", () => {
    const { headerRow, mapping } = detectEquipmentMapping(rows);
    const p = parseEquipmentRows(rows, headerRow, mapping);
    expect(p).toHaveLength(4);
    expect(p[0]).toMatchObject({ code: "INV-001", status: "en_service", criticality: "vitale", commissioned_on: "2022-03-15", warranty_end: "2027-03-15", row: 3, warnings: [] });
    expect(p[1]).toMatchObject({ status: "hors_service", criticality: "haute", commissioned_on: null, warnings: ["date"] });
    expect(p[2]!.warnings).toContain("duplicateInFile");
    expect(p[3]!.warnings).toEqual(expect.arrayContaining(["status", "code"]));
    expect(p[3]!.status).toBe("en_service");
  });
  it("clé de doublon insensible à la casse/accents", () => {
    expect(dedupeKey({ manufacturer: "Acmé", model: "M1", serial_number: "sn1" })).toBe(dedupeKey({ manufacturer: "ACME", model: "m1", serial_number: "SN1" }));
    expect(dedupeKey({ code: "eq-1" })).toBe("code:EQ-1");
    expect(dedupeKey({})).toBeNull();
  });
  it("états et criticités", () => {
    expect(mapStatus("Réformé")).toBe("reforme");
    expect(mapStatus("en panne")).toBe("en_panne");
    expect(mapCriticality("Faible")).toBe("faible");
    expect(parseLooseDate("29/02/2024")).toBe("2024-02-29");
    expect(parseLooseDate("29/02/2023")).toBeNull();
  });
});

describe("maintenance", () => {
  it("échéance en retard / proche / ok", () => {
    expect(planState("2026-11-30", "2026-12-05")).toBe("overdue");
    expect(planState("2026-12-20", "2026-12-05")).toBe("soon");
    expect(planState("2027-03-01", "2026-12-05")).toBe("ok");
  });
});

describe("intervention hors ligne", () => {
  const base = { client_uuid: randomUUID(), project_id: randomUUID(), types: ["preventive"], title: "Préventif", started_on: "2026-12-01" };
  it("terminée exige un résultat ; critère exige sa source", () => {
    expect(interventionDraftSchema.safeParse({ ...base, finished: true }).success).toBe(false);
    expect(interventionDraftSchema.safeParse({ ...base, finished: true, result: "conforme" }).success).toBe(true);
    expect(interventionDraftSchema.safeParse({ ...base, measurements: [{ label: "Pureté", value: "93,5", min_value: "93" }] }).success).toBe(false);
    const ok = interventionDraftSchema.parse({ ...base, measurements: [{ label: "Pureté", value: "93,5", min_value: "93", criterion_source: "Protocole" }] });
    expect(ok.measurements[0]!.value).toBe("93.5");
  });
  it("empreinte stable indépendante de l'ordre des clés", () => {
    expect(stableStringify({ b: 1, a: [{ y: 2, x: 1 }] })).toBe(stableStringify({ a: [{ x: 1, y: 2 }], b: 1 }));
  });
});
