import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Panel, Ring, StatTile, type FocusKind } from "@/components/today/dashboard";
import type { ReportContent } from "@/lib/reporting/report";

/**
 * Rapport projet — tableau de bord (2026-12-10), à l'écran seulement (masqué à l'impression), calculé sur les chiffres figés du rapport :
 * actions (avancement), risques (critiques), jalons (en retard), état du rapport ; « À faire maintenant » = données manquantes,
 * actions en retard, réserves bloquantes, jalons en retard, synthèse IA disponible, validation du brouillon.
 */
export async function ReportDashboard({ projectId, c, draft, canWrite, aiAvailable, hasSummary }: {
  projectId: string; c: ReportContent; draft: boolean; canWrite: boolean; aiAvailable: boolean; hasSummary: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const F = c.figures;
  const closed = F.actionsDone, total = F.actionsDone + F.actionsOpen;
  const p = `/projects/${projectId}`;

  const focus: { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string }[] = [];
  if (c.missing.length > 0) focus.push({ key: "missing", kind: "action", href: "#donnees-manquantes", cta: t("reportDash.cta.see"),
    title: t("reportDash.f.missing", { n: c.missing.length }), sub: t("reportDash.f.missingSub") });
  if (F.reservationsBlocking > 0) focus.push({ key: "res", kind: "reservation", href: `${p}?tab=risques`, cta: t("reportDash.cta.handle"),
    title: t("reportDash.f.reservations", { n: F.reservationsBlocking }), sub: t("reportDash.f.reservationsSub") });
  if (F.actionsOverdue > 0) focus.push({ key: "act", kind: "action", href: `${p}?tab=actions`, cta: t("reportDash.cta.handle"),
    title: t("reportDash.f.overdue", { n: F.actionsOverdue }), sub: t("reportDash.f.overdueSub") });
  if (F.milestonesLate > 0) focus.push({ key: "ms", kind: "milestone", href: `${p}?tab=planning`, cta: t("reportDash.cta.plan"),
    title: t("reportDash.f.milestones", { n: F.milestonesLate }), sub: t("reportDash.f.milestonesSub") });
  if (draft && canWrite && aiAvailable && !hasSummary) focus.push({ key: "ai", kind: "action", href: "#synthese-ia", cta: t("reportDash.cta.see"),
    title: t("reportDash.f.ai"), sub: t("reportDash.f.aiSub") });
  if (draft && canWrite) focus.push({ key: "validate", kind: "po", href: "#rapport-entete", cta: t("reportDash.cta.review"),
    title: t("reportDash.f.validate"), sub: t("reportDash.f.validateSub") });

  return (
    <div className="mb-4 print:hidden">
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("reportDash.actions")} value={fmt.number(F.actionsOpen)} href={`${p}?tab=actions`}
          sub={t("reportDash.actionsSub", { done: F.actionsDone, created: F.actionsNew })}
          trend={F.actionsOverdue > 0 ? { text: t("reportDash.overdue", { n: F.actionsOverdue }), tone: "danger" } : null}>
          {total > 0 && <Ring value={closed} max={total} label={t("reportDash.actionsRing", { done: closed, total })} />}
        </StatTile>
        <StatTile label={t("reportDash.risks")} value={fmt.number(F.risksOpen)} href={`${p}?tab=risques`}
          sub={t("reportDash.risksSub", { n: F.reservationsBlocking })}
          trend={F.risksCritical > 0 ? { text: t("reportDash.critical", { n: F.risksCritical }), tone: "danger" } : null} />
        <StatTile label={t("reportDash.milestones")} value={fmt.number(F.milestonesNext)} href={`${p}?tab=planning`}
          sub={t("reportDash.milestonesSub")}
          trend={F.milestonesLate > 0 ? { text: t("reportDash.late", { n: F.milestonesLate }), tone: "warn" } : null} />
        <StatTile label={t("reportDash.journal")} value={fmt.number(F.journal)} href={`${p}?tab=journal`}
          sub={t("reportDash.journalSub", { n: F.decisions })}
          trend={c.missing.length ? { text: t("reportDash.missing", { n: c.missing.length }), tone: "warn" } : null} />
      </div>
      <Panel id="rapport-a-faire" title={t("reportDash.focus")}>
        {focus.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
            <p className="font-medium">{draft ? t("reportDash.readOnly") : t("reportDash.allClear")}</p></div>
        ) : <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>}
      </Panel>
    </div>
  );
}
