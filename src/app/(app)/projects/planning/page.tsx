import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Gantt, buildGanttRows } from "@/components/planning/gantt";
import { ProjectTabs } from "@/components/projects/project-tabs";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess } from "@/lib/data-io/engine";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { GANTT_ZOOMS, ganttWindow, type GanttZoom } from "@/lib/domain/gantt";
import { projectHealth } from "@/lib/domain/today";
import { loadOptions } from "@/lib/queries/options";
import { cn } from "@/lib/utils";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";
import { ScopeNote } from "@/components/shell/scope-bar";
import { scopedFilters } from "@/lib/scope";

export const generateMetadata = titled("planning");
/** Au-delà, la frise devient illisible : les projets suivants sont signalés (filtrer par entité), jamais masqués en silence. */
const MAX_PROJECTS = 200;
type SP = { zoom?: string; entity?: string };

/** Planning des projets (vue chef de projet) : projets actifs, leurs jalons et retards sur une frise. */
export default async function PlanningPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("projects.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const zoom: GanttZoom = (GANTT_ZOOMS as readonly string[]).includes(sp.zoom ?? "") ? (sp.zoom as GanttZoom) : "mois";
  const sc = await scopedFilters(sp, ["entity"] as const);
  const entity = sc.entity;
  const today = await serverToday();
  const { from, to } = ganttWindow(today, zoom);

  const data = await dbAsCurrentUser(async (tx) => {
    const options = await loadOptions(tx, ["entities"]);
    const projects = await tx`SELECT p.id, p.code, p.title, p.status, p.start_date::text AS start_date, p.end_date::text AS end_date,
        (SELECT count(*)::int FROM milestones m WHERE m.project_id = p.id AND m.status NOT IN ('atteint','annule') AND m.due_date < current_date) AS late_ms,
        (SELECT count(*)::int FROM reservations r WHERE r.project_id = p.id AND r.status <> 'levee' AND r.is_blocking) AS blocking,
        (SELECT count(*)::int FROM risks r WHERE r.project_id = p.id AND r.status <> 'clos' AND r.criticity >= 15) AS crit_risks
      FROM projects p WHERE p.archived_at IS NULL AND p.status IN ('preparation','actif','suspendu')
        AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`}
      ORDER BY p.code LIMIT ${MAX_PROJECTS}`;
    const [{ total }] = await tx`SELECT count(*)::int AS total FROM projects p WHERE p.archived_at IS NULL AND p.status IN ('preparation','actif','suspendu')
        AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`}` as unknown as [{ total: number }];
    const ids = projects.map((p) => String(p.id));
    const milestones = ids.length ? await tx`SELECT m.id, m.project_id, m.title, m.due_date::text AS due_date, m.status, m.achieved_on::text AS achieved_on, dep.due_date::text AS depends_due
      FROM milestones m LEFT JOIN milestones dep ON dep.id = m.depends_on WHERE m.project_id = ANY(${ids}::uuid[]) ORDER BY m.due_date` : [];
    return { options, projects, milestones, total };
  });

  const rows = buildGanttRows(
    data.projects.map((p) => ({ id: String(p.id), code: String(p.code), title: String(p.title), start_date: (p.start_date as string) ?? null, end_date: (p.end_date as string) ?? null,
      health: projectHealth({ status: String(p.status), blocking: Number(p.blocking), late_ms: Number(p.late_ms), crit_risks: Number(p.crit_risks) }) })),
    data.milestones.map((m) => ({ id: String(m.id), project_id: String(m.project_id), title: String(m.title), due_date: String(m.due_date), status: String(m.status),
      achieved_on: (m.achieved_on as string) ?? null, depends_due: (m.depends_due as string) ?? null })),
    today,
    { late: (n) => t("planning.lateBy", { days: n }), health: (h) => t(`planning.health.${h}`), withProjects: true },
  );
  const lateCount = data.milestones.filter((m) => !["atteint", "annule"].includes(String(m.status)) && String(m.due_date) < today).length;
  const href = (z: string) => `/projects/planning?zoom=${z}${entity ? `&entity=${entity}` : ""}`;

  return (
    <>
      <PageHeader title={t("projects.title")} description={t("planning.summary", { projects: data.total, late: lateCount })}
        actions={<DataMenu kind="milestone" {...dataAccess(user.role, "milestone")} />} />
      <ProjectTabs current="planning" />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex overflow-hidden rounded-md border border-border text-sm" role="group" aria-label={t("planning.zoom")}>
          {GANTT_ZOOMS.map((z) => (
            <Link key={z} href={href(z)} aria-current={zoom === z ? "page" : undefined}
              className={cn("px-3 py-1.5", zoom === z ? "bg-surface-2 font-medium" : "hover:bg-surface-2")}>{t(`planning.zooms.${z}`)}</Link>
          ))}
        </div>
        <ScopeNote applied={sc.applied} />
        <form method="get" className="flex items-end gap-2 text-sm">
          <input type="hidden" name="zoom" value={zoom} />
          <select name="entity" defaultValue={entity ?? ""} aria-label={t("fields.legal_entity_id")} className="h-9 rounded-md border border-border bg-surface px-2">
            <option value="">{t("fields.legal_entity_id")} : {t("common.all")}</option>
            {(data.options.entities ?? []).map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
          </select>
          <button type="submit" className="h-9 rounded-md border border-border bg-surface px-3 hover:bg-surface-2">{t("common.apply")}</button>
        </form>
      </div>
      {data.total > data.projects.length && <Alert tone="warn" className="mb-4">{t("planning.truncated", { shown: data.projects.length, total: data.total })}</Alert>}
      {rows.length === 0 ? <EmptyState title={t("planning.empty")} /> : <Gantt rows={rows} from={from} to={to} zoom={zoom} today={today} />}
    </>
  );
}
