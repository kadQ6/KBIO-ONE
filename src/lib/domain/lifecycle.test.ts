import { describe, expect, it } from "vitest";
import { LIFECYCLE_STAGES, nextStages, stageIndex, stageRequirement } from "./lifecycle";

describe("cycle de vie équipement", () => {
  it("9 états, séquence linéaire puis boucle exploitation ⇄ maintenance", () => {
    expect(LIFECYCLE_STAGES).toHaveLength(9);
    expect(nextStages(null)).toEqual(["commande", "receptionne"]);
    expect(nextStages("commande")).toEqual(["receptionne"]);
    expect(nextStages("forme")).toEqual(["autorise"]);
    expect(nextStages("autorise")).toEqual(["en_maintenance"]);
    expect(nextStages("en_maintenance")).toEqual(["autorise"]);
    expect(stageIndex(null)).toBe(0);
    expect(stageIndex("en_maintenance")).toBe(9);
  });
  it("preuves et décisions exigées", () => {
    expect(stageRequirement("affecte")).toBe("site");
    expect(stageRequirement("installe")).toBe("installation");
    expect(stageRequirement("mis_en_service")).toBe("mes");
    expect(stageRequirement("forme")).toBe("formation");
    expect(stageRequirement("autorise")).toBe("habilitation");
    expect(stageRequirement("en_maintenance")).toBe("note");
    expect(stageRequirement("receptionne")).toBeNull();
  });
});
