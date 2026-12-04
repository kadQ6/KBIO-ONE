import type { ProjectStatus, ProjectType } from "./enums";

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
export const TAB_LOT: Partial<Record<ProjectTab, number>> = { technique: 4, achats: 3, finances: 3, documents: 5, reporting: 6 };

/**
 * Modèles de projet paramétrables : onglets masqués par défaut selon le type.
 * Masquer n'efface aucune donnée ; l'utilisateur peut réafficher (projects.hidden_tabs).
 */
export const PROJECT_TEMPLATES: Record<ProjectType, { hiddenTabs: ProjectTab[]; milestones: string[] }> = {
  ingenierie: { hiddenTabs: ["technique"], milestones: ["Lancement", "APS", "APD", "DCE", "Analyse des offres"] },
  installation: { hiddenTabs: [], milestones: ["Réception matériel", "Prérequis validés", "Installation", "Mise en service", "Formation", "PV de réception"] },
  oxygene: { hiddenTabs: [], milestones: ["Étude de site", "Livraison", "Installation", "Qualification", "Mise en service", "PV"] },
  maintenance: { hiddenTabs: ["achats"], milestones: ["Inventaire du parc", "Plan de maintenance", "Revue trimestrielle"] },
  vente: { hiddenTabs: ["technique"], milestones: ["Commande", "Expédition", "Livraison", "Début de garantie"] },
  audit: { hiddenTabs: ["achats", "technique"], milestones: ["Lancement", "Inventaire terrain", "Rapport provisoire", "Rapport final"] },
  conseil: { hiddenTabs: ["achats", "technique"], milestones: ["Lancement", "Livrable intermédiaire", "Livrable final"] },
  autre: { hiddenTabs: [], milestones: [] },
};

/** Criticité risque = probabilité × impact (1–25). */
export function riskLevel(criticity: number): "faible" | "moyen" | "eleve" | "critique" {
  if (criticity >= 15) return "critique";
  if (criticity >= 10) return "eleve";
  if (criticity >= 5) return "moyen";
  return "faible";
}
