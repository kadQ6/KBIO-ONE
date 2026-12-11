/**
 * Cycle de vie équipement en 9 états — miroir de app.lifecycle_next_ok / app.lifecycle_event_guard (SQL, migration 0040).
 * L'état n'avance que par une étape enregistrée ; les étapes techniques exigent une intervention validée du bon type,
 * l'autorisation d'exploitation est une décision humaine d'une personne habilitée.
 */
export const LIFECYCLE_STAGES = ["commande", "receptionne", "affecte", "prerequis_valides", "installe", "mis_en_service", "forme", "autorise", "en_maintenance"] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

export function nextStages(from: LifecycleStage | null): LifecycleStage[] {
  if (from === null) return ["commande", "receptionne"];
  if (from === "autorise") return ["en_maintenance"];
  if (from === "en_maintenance") return ["autorise"];
  const i = LIFECYCLE_STAGES.indexOf(from);
  return i >= 0 && i < 7 ? [LIFECYCLE_STAGES[i + 1]!] : [];
}

export type StageRequirement = "site" | "note" | "installation" | "mes" | "formation" | "habilitation" | null;
export function stageRequirement(stage: LifecycleStage): StageRequirement {
  switch (stage) {
    case "affecte": return "site";
    case "prerequis_valides": case "en_maintenance": return "note";
    case "installe": return "installation";
    case "mis_en_service": return "mes";
    case "forme": return "formation";
    case "autorise": return "habilitation";
    default: return null;
  }
}

/** Rang d'affichage (1–9) ; « en maintenance » reste après l'autorisation. */
export function stageIndex(s: LifecycleStage | null): number {
  return s === null ? 0 : LIFECYCLE_STAGES.indexOf(s) + 1;
}
