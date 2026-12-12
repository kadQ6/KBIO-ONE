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

describe("trois axes : déploiement, état technique, autorisation clinique", () => {
  it("sépare les axes et signale les incohérences", async () => {
    const { equipmentAxes } = await import("./lifecycle");
    expect(equipmentAxes("autorise", "en_service")).toEqual({ deployment: "termine", clinical: "autorise", usable: true, issues: [] });
    expect(equipmentAxes("autorise", "en_panne")).toMatchObject({ clinical: "autorise", usable: false, issues: ["autorise_indisponible"] });
    expect(equipmentAxes("en_maintenance", "en_service")).toMatchObject({ deployment: "termine", clinical: "suspendu", usable: false, issues: [] });
    expect(equipmentAxes("prerequis_valides", "en_service")).toMatchObject({ deployment: "prerequis_valides", clinical: "non_autorise", usable: false, issues: ["en_service_non_autorise"] });
    expect(equipmentAxes(null, "en_service")).toMatchObject({ deployment: "non_suivi", clinical: "non_suivi", usable: true, issues: [] });
  });
});
