/** Énumérations métier partagées client/serveur (miroir des CHECK SQL). */
export const ORG_KINDS = ["hopital", "ministere", "ong", "bailleur", "fournisseur", "fabricant", "partenaire", "client", "autre"] as const;
export const PROJECT_TYPES = ["ingenierie", "installation", "oxygene", "maintenance", "vente", "audit", "conseil", "autre"] as const;
export const PROJECT_STATUSES = ["preparation", "actif", "suspendu", "cloture", "cloture_final", "annule"] as const;
export const ACTIVITY_KINDS = ["note", "evenement", "decision", "reunion", "visite", "incident", "livraison"] as const;
export const MILESTONE_STATUSES = ["prevu", "en_cours", "atteint", "en_retard", "annule"] as const;
export const ACTION_STATUSES = ["a_faire", "en_cours", "bloquee", "faite", "annulee"] as const;
export const RISK_STATUSES = ["ouvert", "surveille", "clos"] as const;
export const RESERVATION_STATUSES = ["ouverte", "levee_proposee", "levee"] as const;
export const PROJECT_ROLES = ["responsable", "membre", "technicien", "observateur"] as const;
export const LOCATION_KINDS = ["batiment", "service", "etage", "salle", "autre"] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type ProjectType = (typeof PROJECT_TYPES)[number];

// Business (lot 2) — miroir des CHECK SQL de 0003_business
export const OPP_STAGES = ["detecte", "qualifie", "go_nogo", "consultation", "chiffrage", "offre_envoyee", "negociation", "gagne", "perdu", "abandonne"] as const;
export const OPP_SOURCES = ["appel_offres", "direct", "partenaire", "reseau", "veille", "autre"] as const;
export const ELIGIBILITY = ["a_analyser", "eligible", "partiel", "non_eligible"] as const;
export const RFQ_STATUSES = ["brouillon", "envoyee", "cloturee"] as const;
export const RFQ_SUPPLIER_STATUSES = ["a_envoyer", "envoyee", "relancee", "repondu", "decline"] as const;
export const QUOTE_STATUSES = ["recu", "retenu", "ecarte"] as const;
export const CONFORMITY = ["a_verifier", "conforme", "partiel", "non_conforme"] as const;
export const PROPOSAL_STATUSES = ["brouillon", "validee", "envoyee", "remplacee"] as const;
export const COST_CATEGORIES = ["achat", "fret", "douane", "mobilisation", "personnel", "risque", "autre"] as const;
export type OppStage = (typeof OPP_STAGES)[number];
