import { describe, expect, it } from "vitest";
import { RECORD_DEFS, formDataToRecord } from "./defs";

function fd(entries: [string, string][]) {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
}

describe("définitions d'enregistrements", () => {
  it("chaque champ déclaré existe dans le schéma", () => {
    for (const [kind, def] of Object.entries(RECORD_DEFS)) {
      type S = { shape?: Record<string, unknown>; in?: S };
      const sc = def.schema as unknown as S;
      const shape = (sc.shape ?? sc.in?.shape)!; // schéma transformé (pipe) : on lit l'entrée
      expect(shape, kind).toBeDefined();
      for (const f of def.fields) expect(shape[f.name], `${kind}.${f.name}`).toBeDefined();
    }
  });
  it("convertit multisélection, tags, cases et vides", () => {
    const def = RECORD_DEFS.organization;
    const rec = formDataToRecord(def.fields, fd([["name", " CHU "], ["kinds", "hopital"], ["kinds", "client"], ["tags", "a, b,,"], ["city", ""]]));
    expect(rec).toMatchObject({ name: "CHU", kinds: ["hopital", "client"], tags: ["a", "b"], city: null });
    expect(def.schema.parse(rec)).toMatchObject({ name: "CHU", country: null });
  });
  it("valide un risque et refuse une probabilité hors bornes", () => {
    const base = { project_id: "4f0c6c4e-1b1a-4b8e-9d5b-1c2d3e4f5a6b", title: "Retard douane", impact: "4", status: "ouvert" };
    expect(RECORD_DEFS.risk.schema.safeParse({ ...base, probability: "6" }).success).toBe(false);
    expect(RECORD_DEFS.risk.schema.parse({ ...base, probability: "2" })).toMatchObject({ probability: 2, impact: 4 });
  });
  it("case à cocher réserve bloquante", () => {
    const rec = formDataToRecord(RECORD_DEFS.reservation.fields, fd([["is_blocking", "on"]]));
    expect(rec.is_blocking).toBe(true);
  });
});
