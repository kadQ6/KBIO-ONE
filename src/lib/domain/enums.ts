/** Énumérations métier partagées client/serveur (miroir des CHECK SQL). */
export const ORG_KINDS = ["hopital", "ministere", "ong", "bailleur", "fournisseur", "fabricant", "partenaire", "client", "autre"] as const;
export const PROJECT_TYPES = ["ingenierie", "installation", "pre_installation", "oxygene", "maintenance", "vente", "audit", "conseil", "autre"] as const;
export const PROJECT_STATUSES = ["preparation", "actif", "suspendu", "cloture", "cloture_final", "annule"] as const;
export const ACTIVITY_KINDS = ["note", "evenement", "decision", "reunion", "visite", "incident", "livraison", "email", "document"] as const;
export const MILESTONE_STATUSES = ["prevu", "en_cours", "atteint", "en_retard", "annule"] as const;
export const ACTION_STATUSES = ["a_faire", "en_cours", "bloquee", "faite", "annulee"] as const;
export const RISK_STATUSES = ["ouvert", "surveille", "clos"] as const;
export const RESERVATION_STATUSES = ["ouverte", "levee_proposee", "levee"] as const;
export const PROJECT_ROLES = ["responsable", "membre", "technicien", "observateur"] as const;
export const LOCATION_KINDS = ["batiment", "service", "etage", "salle", "autre"] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type ProjectType = (typeof PROJECT_TYPES)[number];
