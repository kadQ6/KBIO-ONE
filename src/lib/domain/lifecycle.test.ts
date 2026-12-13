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
    expect(equipmentAxes("autorise", "en_service")).toEqual({ deployment: "termine", clinical: "autorise", usable: "oui", issues: [] });
    expect(equipmentAxes("autorise", "en_panne")).toMatchObject({ clinical: "autorise", usable: "non", issues: ["autorise_indisponible"] });
    expect(equipmentAxes("en_maintenance", "en_service")).toMatchObject({ deployment: "termine", clinical: "suspendu", usable: "non", issues: [] });
    expect(equipmentAxes("prerequis_valides", "en_service")).toMatchObject({ deployment: "prerequis_valides", clinical: "non_autorise", usable: "non", issues: ["en_service_non_autorise"] });
  });

  it("audit 2026-12 : parc historique en service = autorisation clinique non vérifiée, jamais « utilisable : oui »", async () => {
    const { equipmentAxes } = await import("./lifecycle");
    expect(equipmentAxes(null, "en_service")).toEqual({ deployment: "non_suivi", clinical: "non_suivi", usable: "non_verifie", issues: ["autorisation_non_verifiee"] });
    expect(equipmentAxes(null, "en_panne")).toMatchObject({ usable: "non", issues: [] });
  });

  it("audit 2026-12 : une réserve bloquante apparue après l'autorisation suspend le verdict d'exploitation", async () => {
    const { equipmentAxes } = await import("./lifecycle");
    expect(equipmentAxes("autorise", "en_service", true)).toEqual({ deployment: "termine", clinical: "suspendu", usable: "non", issues: ["reserve_bloquante"] });
    expect(equipmentAxes(null, "en_service", true)).toMatchObject({ usable: "non", issues: ["reserve_bloquante", "autorisation_non_verifiee"] });
    // Équipement non critique : réserve levée → verdict rétabli sans aucune écriture
    expect(equipmentAxes("autorise", "en_service", false)).toMatchObject({ clinical: "autorise", usable: "oui" });
  });

  it("audit 2026-12 (0057) : équipement critique, réserve levée → suspendu jusqu'à réautorisation humaine", async () => {
    const { equipmentAxes, isCritical } = await import("./lifecycle");
    expect(equipmentAxes("autorise", "en_service", false, true)).toEqual({ deployment: "termine", clinical: "suspendu", usable: "non", issues: ["reautorisation_requise"] });
    // Réserve encore ouverte : c'est elle qui est signalée
    expect(equipmentAxes("autorise", "en_service", true, true)).toMatchObject({ clinical: "suspendu", issues: ["reserve_bloquante"] });
    expect(nextStages("autorise", true)).toEqual(["autorise", "en_maintenance"]);
    expect(nextStages("en_maintenance", true)).toEqual(["autorise"]);
    expect([isCritical("vitale"), isCritical("haute"), isCritical("moyenne"), isCritical(null)]).toEqual([true, true, false, false]);
  });
});
