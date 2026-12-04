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
  oppStage: { detecte: "neutral", qualifie: "info", go_nogo: "warn", consultation: "accent", chiffrage: "accent", offre_envoyee: "info", negociation: "warn", gagne: "ok", perdu: "danger", abandonne: "neutral" },
  rfqStatus: { brouillon: "neutral", envoyee: "info", cloturee: "ok" },
  rfqSupplierStatus: { a_envoyer: "neutral", envoyee: "info", relancee: "warn", repondu: "ok", decline: "danger" },
  quoteStatus: { recu: "info", retenu: "ok", ecarte: "neutral" },
  conformity: { a_verifier: "warn", conforme: "ok", partiel: "warn", non_conforme: "danger" },
  proposalStatus: { brouillon: "neutral", validee: "ok", envoyee: "info", remplacee: "neutral" },
  eligibility: { a_analyser: "warn", eligible: "ok", partiel: "warn", non_eligible: "danger" },
  matchStatus: { propose: "warn", valide: "ok", rejete: "neutral" },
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
