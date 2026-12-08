import { getTranslations } from "next-intl/server";
import { ViewTabs } from "@/components/ui/view-tabs";

export const PROJECT_VIEWS = ["tableau", "portefeuille", "planning", "journal", "actions", "risques"] as const;
export type ProjectView = (typeof PROJECT_VIEWS)[number];

/** Onglets du module Projets : Tableau de bord, Liste (portefeuille), Planning, Journal de bord, Actions, Risques (tous projets, droits appliqués). */
export async function ProjectTabs({ current }: { current: ProjectView }) {
  const t = await getTranslations();
  const href = (v: ProjectView) => (v === "planning" ? "/projects/planning" : v === "tableau" ? "/projects" : v === "portefeuille" ? "/projects?view=liste" : `/projects?view=${v}`);
  const label = (v: ProjectView) => (v === "tableau" ? t("projectsDash.tabDashboard") : v === "portefeuille" ? t("projectsDash.tabList") : t(`projects.views.${v}`));
  return <ViewTabs label={t("projects.title")} current={current}
    tabs={PROJECT_VIEWS.map((v) => ({ key: v, label: label(v), href: href(v) }))} />;
}
