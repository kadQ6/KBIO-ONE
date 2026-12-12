import { z } from "zod";
import { ForbiddenError } from "@/lib/auth/session";

export type ActionState = { ok?: boolean; error?: string; fieldErrors?: Record<string, string>; data?: Record<string, string> } | undefined;

export function zodFieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const k = issue.path.join(".");
    if (k && !out[k]) out[k] = issue.message;
  }
  return out;
}

const KNOWN_DB_ERRORS: [RegExp, string][] = [
  [/plus d.équipements que d.unités reçues/, "fleet.none"],
  [/Réception : .* équipement\(s\) au parc|equipment_receipt_fk/, "finance.err.receiptFleet"],
  [/Équipement archivé existant/, "bio.err.archivedDuplicate"],
  [/Valeur d.acquisition : devise requise/, "bio.err.acquisitionCurrency"],
  [/Envoi bloqué : .* « sans objet » sans justification/, "business.compliance.blockedUnjustified"],
  [/Envoi bloqué : .* éliminatoire/, "business.compliance.blockedSend"],
  [/Envoi bloqué : matrice de conformité incomplète/, "business.compliance.blockedIncomplete"],
  [/tender_compliance_na_justified/, "business.compliance.err.naJustification"],
  [/Fournisseur retenu : devis validé/, "business.compare.err.selectQuote"],
  [/Fournisseur retenu : aucune ligne rapprochée validée/, "business.compare.err.selectLine"],
  [/reste à payer de la paie|Montant inférieur au total déjà payé/, "finance.payroll.err.overPaid"],
  [/Paie déjà payée/, "finance.payroll.err.paid"],
  [/partagé avec d.autres factures/, "finance.payroll.err.sharedPayment"],
  [/non annulée peut être requalifiée|créditée par un avoir/, "finance.payroll.err.notEligible"],
  [/payroll_runs_tenant_id_legal_entity_id_reference_key/, "finance.payroll.err.duplicate"],
  [/payroll_lines_run_id_person_id_key/, "finance.payroll.err.lineDuplicate"],
  [/Seuls les salariés de l.entité figurent sur sa paie/, "finance.payroll.err.notEmployee"],
  [/Seule une facture fournisseur se rattache|payé par la paie, pas par facture/, "finance.payroll.err.notConsultant"],
  [/Affectation totale supérieure/, "hr.err.overAllocated"],
  [/période d.emploi/, "hr.err.outsidePeriod"],
  [/"hr_people_employer"/, "hr.err.employer"],
  [/Mission en chevauchement/, "hr.err.missionOverlap"],
  [/Stock disponible insuffisant pour cette réservation/, "gmao.err.reservationStock"],
  [/Stock réservé pour une autre intervention/, "gmao.err.stockReserved"],
  [/Réservation impossible : intervention/, "gmao.err.reservationLocked"],
  [/Réservation close/, "gmao.err.reservationClosed"],
  [/Période clôturée/, "finance.err.periodClosed"],
  [/Budget validé immuable/, "finance.err.budgetLocked"],
  [/Facture validée immuable|Facture validée : suppression/, "finance.err.invoiceLocked"],
  [/Numéro de facture fournisseur obligatoire/, "finance.invoices.numberRequired"],
  [/annulation impossible/, "finance.err.cannotCancel"],
  [/lignes figées|fournisseur, devise et taux figés/, "finance.err.poLocked"],
  [/Approbation réservée/, "finance.err.approvalRole"],
  [/TVA récupérable : (facture|note)/, "finance.vat.notEligible"],
  [/TVA récupérable : date/, "finance.vat.dateBeforeInvoice"],
  [/Transition de commande interdite|Seule une demande/, "finance.err.poTransition"],
  [/non envoyée/, "finance.err.notSent"],
  [/Quantité reçue supérieure/, "finance.err.overReceipt"],
  [/reste dû|montant du paiement/, "finance.err.overAllocation"],
  [/Devise du paiement/, "finance.err.currencyMismatch"],
  [/incohérent/, "finance.err.inconsistent"],
  [/Validation réservée/, "bio.err.validateRole"],
  [/Cycle de vie : étape non autorisée/, "bio.lifecycle.err.sequence"],
  [/Cycle de vie : site d.affectation/, "bio.lifecycle.err.site"],
  [/Cycle de vie : commentaire requis/, "bio.lifecycle.err.note"],
  [/Cycle de vie : intervention validée requise/, "bio.lifecycle.err.evidence"],
  [/Cycle de vie : date future/, "bio.lifecycle.err.future"],
  [/Cycle de vie : (droits insuffisants|décision humaine)/, "errors.forbidden"],
  [/Cycle de vie : équipement archivé/, "bio.lifecycle.err.archived"],
  [/Autorisation réservée/, "bio.err.authorizeRole"],
  [/Autorisation impossible : équipement techniquement indisponible/, "bio.lifecycle.err.unavailable"],
  [/réserve bloquante/, "bio.err.blocking"],
  [/résultat non conforme/, "bio.err.nonConforme"],
  [/intervention non validée/, "bio.err.notValidated"],
  [/signataire client requis/, "bio.err.signatory"],
  [/Intervention validée : non modifiable|Signature immuable/, "bio.err.locked"],
  [/Transition d'intervention interdite/, "bio.err.transition"],
  [/Stock insuffisant/, "bio.err.stock"],
  [/Transfert de stock incohérent|stock_movements_cost/, "gmao.err.stockTransfer"],
  [/Transition atelier|Passage atelier clos|commence à l'entrée/, "gmao.err.workshopTransition"],
  [/Réparation effectuée à décrire/, "gmao.err.repairRequired"],
  [/"workshop_jobs_check1"/, "gmao.err.workshopDiagnosis"],
  [/"workshop_jobs_check2"/, "gmao.err.workshopDates"],
  [/workshop_open_equipment_idx/, "gmao.err.workshopOpen"],
  [/Rapport validé|Faits du rapport immuables/, "reports.err.locked"],
  [/Autorisation d'envoi de données requise/, "ai.err.consentRequired"],
  [/Emplacement hors du site/, "bio.err.location"],
  [/rapproché en banque/, "finance.err.paymentReconciled"],
  [/Devise du projet verrouillée/, "finance.err.currencyLocked"],
  [/Avoir supérieur au montant restant/, "finance.err.creditExceeds"],
  [/déjà affecté aux factures|tiers, sens, devise et entité non modifiables/, "finance.err.paymentAllocated"],
  [/Transition non autorisée|Demande close/, "gmao.err.transition"],
  [/hors de la base GMAO|autre base GMAO/, "gmao.err.otherBase"],
  [/Transfert impossible/, "gmao.err.transferOpen"],
  [/Résolution antérieure/, "gmao.err.dates"],
  [/Technicien inactif/, "gmao.err.technicianInactive"],
  [/Checklist incomplète/, "gmao.err.checklistIncomplete"],
  [/Commentaire requis pour un point non conforme/, "gmao.err.nokComment"],
  [/Valeur mesurée requise/, "gmao.err.valueRequired"],
  [/hors validité d'étalonnage/, "gmao.err.ecmeExpired"],
  [/Instrument indisponible/, "gmao.err.toolUnavailable"],
  [/on table "(intervention_workers|intervention_tools)"/, "gmao.err.inUse"],
];

/** Traduit les erreurs techniques en clés i18n sans divulguer de détails internes. */
export function mapError(e: unknown): ActionState {
  if (e instanceof ForbiddenError) return { error: "errors.forbidden" };
  const code = (e as { code?: string })?.code;
  const msg = (e as { message?: string })?.message ?? "";
  if (code === "FXMISS") return { error: "finance.missingRate" };
  if (code === "REAUTH") return { error: "auth.reauth.required" };
  if (code === "MFA_LOCKED") return { error: "auth.mfa.locked" };
  if (code === "SPREADSHEET_TOO_LARGE") return { error: "errors.spreadsheetTooLarge" };
  if (code === "QUOTE_MISSING") return { error: "errors.forbidden" };
  if (code === "FLEET_LINE") return { error: "errors.forbidden" };
  if (code === "FLEET_NONE") return { error: "fleet.none" };
  if (code === "QUOTE_NOT_VALID") return { error: "business.toOrder.errNotValid" };
  if (code === "QUOTE_NO_PROJECT") return { error: "business.toOrder.errNoProject" };
  if (code === "QUOTE_NO_LINES") return { error: "business.toOrder.errNoLines" };
  // Règles métier levées par la base (messages contrôlés, traduits côté interface)
  for (const [re, key] of KNOWN_DB_ERRORS) if (re.test(msg)) return { error: key };
  if (code === "23505") return { error: "errors.duplicate" };
  if (code === "42501" || /row-level security/.test(msg)) return { error: "errors.forbidden" };
  if (code === "40001" || msg.includes("VERSION_CONFLICT")) return { error: "errors.conflict" };
  if (code === "23514" || code === "22P02" || code === "23503") return { error: "errors.validation" };
  console.error("[action]", e);
  return { error: "errors.generic" };
}

/** Champs vides → null ; utile pour FormData. */
export function formToObject(form: FormData): Record<string, string | null> {
  const o: Record<string, string | null> = {};
  for (const [k, v] of form.entries()) {
    if (typeof v === "string") o[k] = v.trim() === "" ? null : v.trim();
  }
  return o;
}
