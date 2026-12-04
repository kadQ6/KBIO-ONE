import { describe, expect, it } from "vitest";
import { PROJECT_STATUSES } from "./enums";
import { PROJECT_TRANSITIONS, canTransition, riskLevel } from "./projects";

describe("statuts projet", () => {
  it("autorise et refuse les transitions attendues", () => {
    expect(canTransition("preparation", "actif")).toBe(true);
    expect(canTransition("actif", "preparation")).toBe(false);
    expect(canTransition("cloture_final", "actif")).toBe(false);
    expect(canTransition("annule", "annule")).toBe(true);
  });
  it("couvre tous les statuts", () => {
    expect(Object.keys(PROJECT_TRANSITIONS).sort()).toEqual([...PROJECT_STATUSES].sort());
  });
});

describe("criticité", () => {
  it("classe les niveaux", () => {
    expect(riskLevel(25)).toBe("critique");
    expect(riskLevel(12)).toBe("eleve");
    expect(riskLevel(6)).toBe("moyen");
    expect(riskLevel(2)).toBe("faible");
  });
});
