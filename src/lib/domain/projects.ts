import type { ProjectStatus, ProjectType } from "./enums";
import { NATURE_OF_TYPE, NATURE_TEMPLATES } from "./project-natures";

/** Transitions autorisées — miroir de app.project_transition_ok (SQL). */
export const PROJECT_TRANSITIONS: Record<ProjectStatus, ProjectStatus[]> = {
  preparation: ["actif", "annule"],
  actif: ["suspendu", "cloture", "annule"],
  suspendu: ["actif", "cloture", "annule"],
  cloture: ["cloture_final", "actif"],
  cloture_final: [],
  annule: [],
};

export function canTransition(from: ProjectStatus, to: ProjectStatus): boolean {
  return from === to || PROJECT_TRANSITIONS[from].includes(to);
}

export const PROJECT_TABS = ["synthese", "journal", "planning", "actions", "risques", "equipe", "technique", "achats", "finances", "documents", "reporting"] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

/** Onglets non livrés : lot de livraison (affichage explicite, sans données fictives). */
export const TAB_LOT: Partial<Record<ProjectTab, number>> = {};

/**
 * Modèles de projet paramétrables : onglets masqués par défaut selon le type, jalons issus des phases de la nature
 * (voir project-natures.ts). Masquer n'efface aucune donnée ; l'utilisateur peut réafficher (projects.hidden_tabs).
 */
const HIDDEN_TABS: Record<ProjectType, ProjectTab[]> = {
  ingenierie: ["technique"], installation: [], pre_installation: [], oxygene: [], maintenance: ["achats"],
  vente: ["technique"], audit: ["achats", "technique"], conseil: ["achats", "technique"], autre: [],
};
export const PROJECT_TEMPLATES = Object.fromEntries(
  (Object.keys(HIDDEN_TABS) as ProjectType[]).map((k) => [k, { hiddenTabs: HIDDEN_TABS[k], milestones: NATURE_TEMPLATES[NATURE_OF_TYPE[k]].phases }]),
) as Record<ProjectType, { hiddenTabs: ProjectTab[]; milestones: string[] }>;

/** Criticité risque = probabilité × impact (1–25). */
export function riskLevel(criticity: number): "faible" | "moyen" | "eleve" | "critique" {
  if (criticity >= 15) return "critique";
  if (criticity >= 10) return "eleve";
  if (criticity >= 5) return "moyen";
  return "faible";
}
