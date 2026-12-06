import { getTranslations } from "next-intl/server";
import { ViewTabs } from "@/components/ui/view-tabs";

export const PROJECT_VIEWS = ["portefeuille", "planning", "journal", "actions", "risques"] as const;
export type ProjectView = (typeof PROJECT_VIEWS)[number];

/** Onglets du module Projets : Portefeuille, Planning, Journal de bord, Actions, Risques (tous projets, droits appliqués). */
export async function ProjectTabs({ current }: { current: ProjectView }) {
  const t = await getTranslations();
  const href = (v: ProjectView) => (v === "planning" ? "/projects/planning" : v === "portefeuille" ? "/projects" : `/projects?view=${v}`);
  return <ViewTabs label={t("projects.title")} current={current}
    tabs={PROJECT_VIEWS.map((v) => ({ key: v, label: t(`projects.views.${v}`), href: href(v) }))} />;
}
