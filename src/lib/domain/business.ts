export const OPPORTUNITY_STAGES = ["detecte", "qualifie", "go_nogo", "consultation", "chiffrage", "offre_envoyee", "negociation", "gagne", "perdu", "abandonne"] as const;
export type OpportunityStage = (typeof OPPORTUNITY_STAGES)[number];
export const OPEN_STAGES: OpportunityStage[] = ["detecte", "qualifie", "go_nogo", "consultation", "chiffrage", "offre_envoyee", "negociation"];

/** Miroir de app.opportunity_transition_ok (SQL = source de vérité). */
export const OPPORTUNITY_TRANSITIONS: Record<OpportunityStage, OpportunityStage[]> = {
  detecte: ["qualifie", "perdu", "abandonne"],
  qualifie: ["go_nogo", "detecte", "perdu", "abandonne"],
  go_nogo: ["consultation", "qualifie", "abandonne"],
  consultation: ["chiffrage", "go_nogo", "perdu", "abandonne"],
  chiffrage: ["offre_envoyee", "consultation", "perdu", "abandonne"],
  offre_envoyee: ["negociation", "gagne", "perdu", "abandonne"],
  negociation: ["gagne", "offre_envoyee", "perdu", "abandonne"],
  gagne: [],
  perdu: ["qualifie"],
  abandonne: ["qualifie"],
};

export const STAGES_REQUIRING_REASON: OpportunityStage[] = ["perdu", "abandonne"];
export const STAGES_REQUIRING_OFFER: OpportunityStage[] = ["offre_envoyee", "gagne"];

export const TENDER_STATUSES = ["veille", "analyse", "retenu", "ecarte"] as const;
export const RFQ_STATUSES = ["brouillon", "envoyee", "cloturee"] as const;
export const RFQ_SUPPLIER_STATUSES = ["a_envoyer", "envoyee", "relancee", "repondu", "decline"] as const;
export const INCOTERMS = ["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"] as const;
export const QUOTE_CONFORMITY = ["conforme", "partiel", "non_conforme"] as const;
