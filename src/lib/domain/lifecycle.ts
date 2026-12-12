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

/**
 * Trois axes distincts (2026-12-12, migration 0045) :
 * - déploiement : étapes Commandé → Formation réalisée (« termine » une fois l'autorisation atteinte) ;
 * - état technique : equipment.status, tenu par la GMAO (demandes, atelier) ;
 * - autorisation clinique : décision habilitée « autorisé » ou suspension (étape « en maintenance »).
 * Utilisable en clinique = autorisé ET en service. Les incohérences sont signalées, jamais corrigées en silence.
 */
export type Deployment = "non_suivi" | Exclude<LifecycleStage, "autorise" | "en_maintenance"> | "termine";
export type Clinical = "non_suivi" | "non_autorise" | "autorise" | "suspendu";
export type AxisIssue = "autorise_indisponible" | "en_service_non_autorise";
export const TECH_UNAVAILABLE = ["en_panne", "en_maintenance", "hors_service", "reforme"] as const;

export function equipmentAxes(stage: LifecycleStage | null, status: string): { deployment: Deployment; clinical: Clinical; usable: boolean; issues: AxisIssue[] } {
  const deployment: Deployment = stage === null ? "non_suivi" : stage === "autorise" || stage === "en_maintenance" ? "termine" : stage;
  const clinical: Clinical = stage === null ? "non_suivi" : stage === "autorise" ? "autorise" : stage === "en_maintenance" ? "suspendu" : "non_autorise";
  const issues: AxisIssue[] = [];
  if (clinical === "autorise" && (TECH_UNAVAILABLE as readonly string[]).includes(status)) issues.push("autorise_indisponible");
  if (clinical === "non_autorise" && status === "en_service") issues.push("en_service_non_autorise");
  // Sans suivi du cycle de vie : on ne présume rien de l'autorisation (parc historique), utilisable = état technique seul
  const usable = clinical === "non_suivi" ? status === "en_service" : clinical === "autorise" && status === "en_service";
  return { deployment, clinical, usable, issues };
}
