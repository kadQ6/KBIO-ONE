import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/feedback";
import { riskLevel } from "@/lib/domain/projects";

type Tone = "neutral" | "ok" | "warn" | "danger" | "info" | "accent";
const TONES: Record<string, Record<string, Tone>> = {
  projectStatus: { preparation: "info", actif: "ok", suspendu: "warn", cloture: "accent", cloture_final: "neutral", annule: "neutral" },
  actionStatus: { a_faire: "info", en_cours: "accent", bloquee: "danger", faite: "ok", annulee: "neutral" },
  milestoneStatus: { prevu: "info", en_cours: "accent", atteint: "ok", en_retard: "danger", annule: "neutral" },
  riskStatus: { ouvert: "warn", surveille: "info", clos: "neutral" },
  reservationStatus: { ouverte: "danger", levee_proposee: "warn", levee: "ok" },
  opportunityStage: { detecte: "neutral", qualifie: "info", go_nogo: "info", consultation: "accent", chiffrage: "accent", offre_envoyee: "warn", negociation: "warn", gagne: "ok", perdu: "danger", abandonne: "neutral" },
  tenderStatus: { veille: "neutral", analyse: "info", retenu: "ok", ecarte: "neutral" },
  rfqStatus: { brouillon: "neutral", envoyee: "info", cloturee: "ok" },
  rfqSupplierStatus: { a_envoyer: "neutral", envoyee: "info", relancee: "warn", repondu: "ok", decline: "danger" },
  complianceStatus: { a_verifier: "warn", conforme: "ok", partiel: "info", non_conforme: "danger", sans_objet: "neutral" },
  quoteStatus: { brouillon: "neutral", valide: "ok" },
  proposalStatus: { brouillon: "neutral", validee: "ok" },
  poStatus: { demande: "info", approuvee: "accent", envoyee: "warn", recue_partielle: "warn", recue: "ok", annulee: "neutral" },
  invoiceStatus: { brouillon: "neutral", validee: "ok", annulee: "neutral" },
  expenseStatus: { soumise: "info", approuvee: "accent", remboursee: "ok", rejetee: "neutral" },
  partReservationStatus: { active: "accent", soldee: "ok", liberee: "neutral" },
  hrMissionStatus: { prevue: "info", confirmee: "accent", terminee: "ok", annulee: "neutral" },
  budgetStatus: { brouillon: "neutral", valide: "ok" },
  equipmentStatus: { en_service: "ok", en_panne: "danger", en_maintenance: "warn", en_stock: "info", hors_service: "neutral", reforme: "neutral" },
  criticality: { faible: "neutral", moyenne: "info", haute: "warn", vitale: "danger" },
  interventionStatus: { brouillon: "neutral", terminee: "info", validee: "ok", annulee: "neutral" },
  interventionResult: { conforme: "ok", conforme_reserves: "warn", non_conforme: "danger" },
  authorizationStatus: { non_demandee: "neutral", autorisee: "ok", refusee: "danger", suspendue: "danger" },
  connectionStatus: { non_teste: "neutral", connecte: "ok", erreur: "danger", deconnecte: "neutral" },
  inboxStatus: { a_traiter: "info", rattache: "ok", traite: "ok", ignore: "neutral" },
  draftStatus: { brouillon: "neutral", envoi: "warn", envoye: "ok", echec: "danger" },
  confidence: { haute: "ok", moyenne: "info", faible: "warn", aucune: "neutral" },
  syncStatus: { en_cours: "info", reussi: "ok", echec: "danger" },
  woStatus: { demande: "warn", planifie: "info", en_cours: "accent", resolu: "ok", cloture: "neutral", rejete: "neutral" },
  woPriority: { urgente: "danger", haute: "warn", normale: "info", basse: "neutral" },
  toolStatus: { disponible: "ok", en_etalonnage: "info", hors_service: "danger", reforme: "neutral" },
  toolValidity: { valide: "ok", bientot: "warn", expire: "danger", non_etalonne: "danger", indisponible: "neutral", sans_objet: "neutral" },
  calibrationResult: { conforme: "ok", non_conforme: "danger" },
  checkOutcome: { ok: "ok", nok: "danger", na: "neutral" },
  workshopStatus: { entree: "info", diagnostic: "accent", en_reparation: "accent", attente_pieces: "warn", sorti: "neutral" },
  workshopOutcome: { repare: "ok", irreparable: "danger", sous_traite: "info" },
  accessoryStatus: { present: "ok", manquant: "danger", defectueux: "danger", remplace: "info", retire: "neutral" },
};

export async function StatusBadge({ kind, value }: { kind: keyof typeof TONES; value: string }) {
  const t = await getTranslations("enums");
  return <Badge tone={TONES[kind]?.[value] ?? "neutral"}>{t(`${kind}.${value}`)}</Badge>;
}

export async function RiskBadge({ criticity }: { criticity: number }) {
  const t = await getTranslations("enums.riskLevel");
  const level = riskLevel(criticity);
  const tone: Tone = level === "critique" ? "danger" : level === "eleve" ? "warn" : level === "moyen" ? "info" : "neutral";
  return <Badge tone={tone}>{criticity} · {t(level)}</Badge>;
}
