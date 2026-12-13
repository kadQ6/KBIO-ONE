/**
 * Cycle de vie équipement en 9 états — miroir de app.lifecycle_next_ok / app.lifecycle_event_guard (SQL, migration 0040).
 * L'état n'avance que par une étape enregistrée ; les étapes techniques exigent une intervention validée du bon type,
 * l'autorisation d'exploitation est une décision humaine d'une personne habilitée.
 */
export const LIFECYCLE_STAGES = ["commande", "receptionne", "affecte", "prerequis_valides", "installe", "mis_en_service", "forme", "autorise", "en_maintenance"] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

/** `held` = suspension clinique en cours (0057) : « Autorisé » → « Autorisé » = réautorisation humaine motivée. */
export function nextStages(from: LifecycleStage | null, held = false): LifecycleStage[] {
  if (from === null) return ["commande", "receptionne"];
  if (from === "autorise") return held ? ["autorise", "en_maintenance"] : ["en_maintenance"];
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
export type AxisIssue = "autorise_indisponible" | "en_service_non_autorise" | "autorisation_non_verifiee" | "reserve_bloquante" | "reautorisation_requise";

/** Équipement critique (miroir de app.equipment_is_critical, 0057) : la levée d'une réserve bloquante exige une réautorisation humaine. */
export const CRITICAL_CRITICALITIES = ["haute", "vitale"] as const;
export const isCritical = (c: string | null | undefined) => (CRITICAL_CRITICALITIES as readonly string[]).includes(c ?? "");
/** Utilisable en clinique : « non_verifie » = techniquement disponible mais aucune autorisation tracée (parc historique). */
export type Usable = "oui" | "non" | "non_verifie";
export const TECH_UNAVAILABLE = ["en_panne", "en_maintenance", "hors_service", "reforme"] as const;

/**
 * `blocked` = réserve bloquante ouverte sur l'équipement : le verdict d'exploitation est suspendu tant qu'elle n'est pas levée,
 * même si l'autorisation a été donnée avant son apparition. Équipement non critique : la suspension cesse d'elle-même à la levée.
 * `held` = suspension clinique d'un équipement critique (0057) : elle survit à la levée de la réserve et ne cesse que par une
 * réautorisation humaine habilitée et motivée.
 */
export function equipmentAxes(stage: LifecycleStage | null, status: string, blocked = false, held = false): { deployment: Deployment; clinical: Clinical; usable: Usable; issues: AxisIssue[] } {
  const deployment: Deployment = stage === null ? "non_suivi" : stage === "autorise" || stage === "en_maintenance" ? "termine" : stage;
  let clinical: Clinical = stage === null ? "non_suivi" : stage === "autorise" ? "autorise" : stage === "en_maintenance" ? "suspendu" : "non_autorise";
  const suspended = (blocked || held) && clinical === "autorise";
  if (suspended) clinical = "suspendu";
  const issues: AxisIssue[] = [];
  if (blocked) issues.push("reserve_bloquante");
  else if (held && stage === "autorise") issues.push("reautorisation_requise");
  if (clinical === "autorise" && (TECH_UNAVAILABLE as readonly string[]).includes(status)) issues.push("autorise_indisponible");
  if (clinical === "non_autorise" && status === "en_service") issues.push("en_service_non_autorise");
  // Parc historique (cycle de vie non suivi) : disponibilité technique ≠ autorisation clinique ; on ne présume jamais l'autorisation
  if (clinical === "non_suivi" && status === "en_service") issues.push("autorisation_non_verifiee");
  const usable: Usable = blocked || suspended || status !== "en_service" ? "non"
    : clinical === "autorise" ? "oui" : clinical === "non_suivi" ? "non_verifie" : "non";
  return { deployment, clinical, usable, issues };
}
