/** Business (2026-12-11) : matrice de conformité d'AO, échéancier des réponses attendues, coût rendu destination. */
export const COMPLIANCE_CATEGORIES = ["administratif", "technique"] as const;
export type ComplianceCategory = (typeof COMPLIANCE_CATEGORIES)[number];
export const COMPLIANCE_STATUSES = ["a_verifier", "conforme", "partiel", "non_conforme", "sans_objet"] as const;
export type ComplianceStatus = (typeof COMPLIANCE_STATUSES)[number];

export interface ComplianceItem { category: ComplianceCategory; status: ComplianceStatus; eliminatory: boolean }
export interface ComplianceStats {
  total: number; applicable: number; counts: Record<ComplianceStatus, number>;
  /** Part conforme parmi les exigences applicables (null si aucune). */
  rate: number | null;
  eliminatoryKo: number; eliminatoryPending: number;
  /** Prêt à déposer : rien à vérifier, aucune exigence éliminatoire partielle ou non conforme. */
  ready: boolean;
}

function stats(items: ComplianceItem[]): ComplianceStats {
  const counts = Object.fromEntries(COMPLIANCE_STATUSES.map((s) => [s, 0])) as Record<ComplianceStatus, number>;
  for (const i of items) counts[i.status]++;
  const applicable = items.length - counts.sans_objet;
  // Une exigence éliminatoire ne tolère ni « partiel » ni « non conforme » : l'une ou l'autre bloque le dépôt
  const eliminatoryKo = items.filter((i) => i.eliminatory && (i.status === "non_conforme" || i.status === "partiel")).length;
  const eliminatoryPending = items.filter((i) => i.eliminatory && i.status === "a_verifier").length;
  return {
    total: items.length, applicable, counts,
    rate: applicable > 0 ? Math.round((counts.conforme / applicable) * 1000) / 10 : null,
    eliminatoryKo, eliminatoryPending,
    ready: items.length > 0 && counts.a_verifier === 0 && eliminatoryKo === 0,
  };
}

export function complianceSummary(items: ComplianceItem[]): Record<ComplianceCategory | "global", ComplianceStats> {
  return {
    administratif: stats(items.filter((i) => i.category === "administratif")),
    technique: stats(items.filter((i) => i.category === "technique")),
    global: stats(items),
  };
}

/** Intervalle de relance par défaut (jours). */
export const REMINDER_DAYS = 5;
export type FollowUpState = "en_retard" | "a_relancer" | "en_attente" | "non_envoyee";

const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/**
 * Prochaine relance d'un fournisseur consulté : dernier contact (envoi ou relance) + intervalle,
 * avancée à la veille de l'échéance si elle tombe après ; échéance dépassée sans réponse = en retard.
 */
export function followUp(r: { status: string; sent_on: string | null; last_reminder_on: string | null; due_date: string | null }, today: string, every = REMINDER_DAYS): { state: FollowUpState; next: string | null } {
  if (r.status === "a_envoyer" || !r.sent_on) return { state: "non_envoyee", next: null };
  const last = r.last_reminder_on && r.last_reminder_on > r.sent_on ? r.last_reminder_on : r.sent_on;
  let next = addDays(last, every);
  if (r.due_date) {
    const eve = addDays(r.due_date, -1);
    if (next > eve && eve > last) next = eve;
  }
  if (r.due_date && r.due_date < today) return { state: "en_retard", next: today };
  return { state: next <= today ? "a_relancer" : "en_attente", next };
}

/**
 * Coût rendu destination : composantes attendues selon l'Incoterm (à la charge de l'acheteur).
 * Une composante attendue saisie à 0 est signalée « à compléter » ; DDP : tout est inclus.
 */
export const LANDED_COMPONENTS = ["transport", "insurance", "customs", "destination"] as const;
export type LandedComponent = (typeof LANDED_COMPONENTS)[number];
const BUYER_PAYS: Record<string, LandedComponent[]> = {
  EXW: ["transport", "insurance", "customs", "destination"], FCA: ["transport", "insurance", "customs", "destination"],
  FAS: ["transport", "insurance", "customs", "destination"], FOB: ["transport", "insurance", "customs", "destination"],
  CFR: ["insurance", "customs", "destination"], CPT: ["insurance", "customs", "destination"],
  CIF: ["customs", "destination"], CIP: ["customs", "destination"],
  DAP: ["customs", "destination"], DPU: ["customs", "destination"], DDP: [],
};
export function landedGaps(incoterm: string | null, amounts: Partial<Record<LandedComponent, number>>): LandedComponent[] {
  const expected = incoterm ? BUYER_PAYS[incoterm] ?? LANDED_COMPONENTS.slice() : LANDED_COMPONENTS.slice();
  return expected.filter((k) => !(Number(amounts[k] ?? 0) > 0));
}

/**
 * Lien comparatif technique ↔ matrice de conformité (2026-12-12). Pour une exigence technique reprise d'un besoin :
 * offre retenue (moins-disant validé du comparatif), conformité déclarée par le fournisseur, statut suggéré et
 * incohérence (matrice « conforme » alors que l'offre retenue est partielle / non conforme ou absente).
 */
export interface ComparisonPick {
  supplier: string; designation: string; brand: string | null; model: string | null;
  /** Conformité déclarée du devis (null = non renseignée). */
  conformity: "conforme" | "partiel" | "non_conforme" | null;
  /** Nombre de fournisseurs ayant une ligne validée pour ce besoin. */
  offers: number;
}
export function complianceLink(status: ComplianceStatus, pick: ComparisonPick | null): { suggested: ComplianceStatus | null; response: string | null; inconsistent: boolean } {
  if (!pick) return { suggested: null, response: null, inconsistent: status === "conforme" };
  const what = [pick.brand, pick.model].filter(Boolean).join(" ") || pick.designation;
  return {
    suggested: pick.conformity,
    response: `${what} — ${pick.supplier}`.slice(0, 5000),
    inconsistent: status === "conforme" && pick.conformity !== null && pick.conformity !== "conforme",
  };
}
