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
