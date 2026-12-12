import Link from "next/link";
import { getFormatter, getTimeZone, getTranslations } from "next-intl/server";
import { Chip, FocusItem, HealthTile, Legend, Panel, Segments, StatTile, type FocusKind } from "@/components/today/dashboard";
import { EmptyState } from "@/components/ui/feedback";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { PROJECT_TYPES } from "@/lib/domain/enums";
import { addDays, daysBetween, projectHealth, weekStart, type Health } from "@/lib/domain/today";
import { cn } from "@/lib/utils";

/**
 * Tableau de bord du module Projets (2026-12-08) : données réelles sous RLS.
 * Les tables à contrôle `project_ok` sont filtrées dans des CTE matérialisées avant toute jointure à `projects`.
 */
const ACTIVE = ["preparation", "actif", "suspendu"] as const;
const STATUS_CLASS: Record<(typeof ACTIVE)[number], string> = { preparation: "bg-accent/40", actif: "bg-accent", suspendu: "bg-warn" };
const HEALTH_DOT: Record<Health, string> = { critique: "bg-danger", vigilance: "bg-warn", ok: "bg-ok" };
const WEEKS = 8;
const SHOWN = 18;

/** Périmètre global : entité, pays, projet (la période ne s'applique pas à un état « en cours »). */
export type DashScope = { entity?: string | null; country?: string | null; project?: string | null };

export async function ProjectsDashboard({ scope = {} }: { scope?: DashScope } = {}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const timeZone = await getTimeZone();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const ws = weekStart(today);
  const horizon = addDays(ws, WEEKS * 7);

  const scoped = Boolean(scope.entity || scope.country || scope.project);
  const data = await dbAsCurrentUser(async (tx) => {
    const inScope = tx`${scope.entity ? tx`p.legal_entity_id = ${scope.entity}` : tx`true`} AND ${scope.country ? tx`p.country = ${scope.country}` : tx`true`}
      AND ${scope.project ? tx`p.id = ${scope.project}` : tx`true`}`;
    const projects = await tx`
      WITH ms AS MATERIALIZED (SELECT project_id, due_date, title FROM milestones WHERE status NOT IN ('atteint','annule')),
           ms_agg AS (SELECT project_id, count(*) FILTER (WHERE due_date < ${today}::date)::int AS late_ms, min(due_date) FILTER (WHERE due_date >= ${today}::date) AS next_due
                      FROM ms GROUP BY project_id),
           rs AS MATERIALIZED (SELECT project_id, count(*)::int AS blocking FROM reservations WHERE status <> 'levee' AND is_blocking GROUP BY project_id),
           rk AS MATERIALIZED (SELECT project_id, count(*)::int AS crit_risks FROM risks WHERE status <> 'clos' AND criticity >= 15 GROUP BY project_id)
      SELECT p.id, p.code, p.title, p.status::text AS status, p.project_type::text AS project_type,
             coalesce(ms_agg.late_ms, 0) AS late_ms, ms_agg.next_due::text AS next_due, coalesce(rs.blocking, 0) AS blocking, coalesce(rk.crit_risks, 0) AS crit_risks
      FROM projects p
      LEFT JOIN ms_agg ON ms_agg.project_id = p.id LEFT JOIN rs ON rs.project_id = p.id LEFT JOIN rk ON rk.project_id = p.id
      WHERE p.archived_at IS NULL AND p.status IN ('preparation','actif','suspendu') AND ${inScope} ORDER BY p.code LIMIT 5000`;
    const milestones = await tx`
      WITH m AS MATERIALIZED (SELECT id, title, due_date, project_id FROM milestones
        WHERE status NOT IN ('atteint','annule') AND due_date < ${horizon}::date)
      SELECT m.id, m.title, m.due_date::text AS due_date, p.id AS project_id, p.code FROM m JOIN projects p ON p.id = m.project_id
      WHERE p.archived_at IS NULL AND p.status IN ('preparation','actif','suspendu') AND ${inScope} ORDER BY m.due_date LIMIT 2000`;
    const reservations = await tx`
      WITH r AS MATERIALIZED (SELECT id, title, created_at, project_id FROM reservations WHERE status <> 'levee' AND is_blocking)
      SELECT r.id, r.title, p.id AS project_id, p.code, (count(*) OVER ())::int AS total FROM r JOIN projects p ON p.id = r.project_id
      WHERE p.archived_at IS NULL AND ${inScope} ORDER BY r.created_at LIMIT 10`;
    const risks = await tx`
      WITH r AS MATERIALIZED (SELECT id, title, criticity, created_at, project_id FROM risks WHERE status <> 'clos' AND criticity >= 15)
      SELECT r.id, r.title, r.criticity, p.id AS project_id, p.code, (count(*) OVER ())::int AS total FROM r JOIN projects p ON p.id = r.project_id
      WHERE p.archived_at IS NULL AND p.status NOT IN ('cloture_final','annule') AND ${inScope} ORDER BY r.criticity DESC, r.created_at DESC LIMIT 10`;
    // Hors périmètre : toutes les actions visibles ; avec périmètre : celles des projets retenus seulement
    const [actions] = await tx`
      WITH a AS MATERIALIZED (SELECT due_date, project_id FROM actions WHERE status IN ('a_faire','en_cours','bloquee'))
      SELECT count(*)::int AS open, count(*) FILTER (WHERE a.due_date < ${today}::date)::int AS late FROM a
      ${scoped ? tx`JOIN projects p ON p.id = a.project_id WHERE ${inScope}` : tx``}`;
    return { projects, milestones, reservations, risks, actions };
  });

  type P = { id: string; code: string; title: string; status: (typeof ACTIVE)[number]; project_type: string; late_ms: number; next_due: string | null; blocking: number; crit_risks: number };
  const projects = (data.projects as unknown as P[]).map((p) => {
    const health = projectHealth({ status: p.status, blocking: Number(p.blocking), late_ms: Number(p.late_ms), crit_risks: Number(p.crit_risks) });
    const reasons: string[] = [];
    if (p.status === "suspendu") reasons.push(t("projectStatus.suspendu"));
    if (Number(p.blocking) > 0) reasons.push(t("today.reason.projectBlocking", { count: Number(p.blocking) }));
    if (Number(p.late_ms) > 0) reasons.push(t("today.reason.projectOverdue", { count: Number(p.late_ms) }));
    if (Number(p.crit_risks) > 0) reasons.push(t("today.reason.projectRisk", { count: Number(p.crit_risks) }));
    return { ...p, health, reasons };
  });
  if (projects.length === 0) return <EmptyState title={t("projectsDash.empty")} />;
  const rank: Record<Health, number> = { critique: 0, vigilance: 1, ok: 2 };
  const heat = [...projects].sort((a, b) => rank[a.health] - rank[b.health] || a.code.localeCompare(b.code));

  const byStatus = ACTIVE.map((s) => ({ s, n: projects.filter((p) => p.status === s).length }));
  const hc = { critique: projects.filter((p) => p.health === "critique").length, vigilance: projects.filter((p) => p.health === "vigilance").length, ok: projects.filter((p) => p.health === "ok").length };
  const ms = data.milestones.map((m) => ({ id: String(m.id), title: String(m.title), due: String(m.due_date), project_id: String(m.project_id), code: String(m.code) }));
  const lateMs = ms.filter((m) => m.due < today);
  const ms30 = ms.filter((m) => m.due >= today && m.due <= addDays(today, 30)).length;
  const weeks = Array.from({ length: WEEKS }, (_, i) => {
    const from = addDays(ws, i * 7), to = addDays(from, 7);
    return { from, n: ms.filter((m) => m.due >= from && m.due < to).length };
  });
  const weekMax = Math.max(...weeks.map((w) => w.n), 0);
  const byType = PROJECT_TYPES.map((ty) => ({ ty, n: projects.filter((p) => p.project_type === ty).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  const typeMax = Math.max(...byType.map((x) => x.n), 0);
  const openActions = Number(data.actions?.open ?? 0), lateActions = Number(data.actions?.late ?? 0);
  const noNext = projects.filter((p) => p.status === "actif" && !p.next_due);
  const day = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const candidates: Focus[] = [
    ...data.reservations.map((r) => ({ key: `r-${r.id}`, kind: "reservation" as const, title: String(r.title), href: `/projects/${r.project_id}?tab=risques`,
      cta: t("today.dash.cta.handle"), sub: `${r.code} · ${t("today.alertKind.reservation")}` })),
    ...lateMs.map((m) => ({ key: `m-${m.id}`, kind: "milestone" as const, title: m.title, href: `/projects/${m.project_id}?tab=planning`, cta: t("common.open"),
      sub: `${m.code} · ${t("today.reason.msOverdue", { days: -daysBetween(today, m.due) })}` })),
    ...data.risks.map((r) => ({ key: `k-${r.id}`, kind: "risk" as const, title: String(r.title), href: `/projects/${r.project_id}?tab=risques`, cta: t("today.dash.cta.handle"),
      sub: `${r.code} · ${t("today.alertKind.risk")} (${r.criticity})` })),
    ...noNext.map((p) => ({ key: `n-${p.id}`, kind: "milestone" as const, title: p.title, href: `/projects/${p.id}?tab=planning`, cta: t("projectsDash.plan"),
      sub: `${p.code} · ${t("projectsDash.noNextMilestone")}` })),
  ];
  const focus = candidates.slice(0, 5);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("projectsDash.active")} value={String(projects.length)} href="/projects?view=liste" sub={t("projectsDash.activeSub")}>
          <Segments label={t("projectsDash.activeChart", { preparation: byStatus[0]!.n, actif: byStatus[1]!.n, suspendu: byStatus[2]!.n })}
            parts={byStatus.map((b) => ({ key: b.s, value: b.n, className: STATUS_CLASS[b.s], title: `${t(`enums.projectStatus.${b.s}`)} : ${b.n}` }))} />
          <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-muted">
            {byStatus.map((b) => <span key={b.s}><span className="font-semibold text-fg">{b.n}</span> {t(`enums.projectStatus.${b.s}`).toLowerCase()}</span>)}
          </p>
        </StatTile>
        <StatTile label={t("today.dash.health")} value={String(hc.critique + hc.vigilance)} sub={t("projectsDash.healthSub")}>
          <Segments label={t("today.dash.healthChart", hc)} parts={(["critique", "vigilance", "ok"] as const).map((h) => ({ key: h, value: hc[h], className: HEALTH_DOT[h],
            title: `${t(`today.health.${h}`)} : ${hc[h]}` }))} />
          <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-muted">
            {(["critique", "vigilance", "ok"] as const).map((h) => <span key={h}><span className="font-semibold text-fg">{hc[h]}</span> {t(`today.health.${h}`).toLowerCase()}</span>)}
          </p>
        </StatTile>
        <StatTile label={t("projectsDash.milestones30")} value={String(ms30)} href="/projects/planning" sub={t("projectsDash.milestones30Sub")}
          trend={lateMs.length > 0 ? { text: t("projectsDash.lateMilestones", { n: lateMs.length }), tone: "danger" } : { text: t("projectsDash.noneLate"), tone: "ok" }} />
        <StatTile label={t("projectsDash.lateActions")} value={String(lateActions)} href="/projects?view=actions"
          sub={t("projectsDash.lateActionsSub", { n: openActions })} trend={openActions > 0 && lateActions === 0 ? { text: t("projectsDash.noneLate"), tone: "ok" } : null} />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel id="projets-focus" title={t("projectsDash.focus")} className="lg:col-span-3" link={{ href: "/projects?view=risques", label: t("common.seeAll") }}>
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("projectsDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {data.reservations.length > 0 && <Chip href="/projects?view=risques" label={t("today.alertKind.reservation")} count={Number(data.reservations[0]?.total ?? 0)} tone="danger" />}
            {lateMs.length > 0 && <Chip href="/projects/planning" label={t("today.alertKind.milestone")} count={lateMs.length} tone="danger" />}
            {data.risks.length > 0 && <Chip href="/projects?view=risques" label={t("today.alertKind.risk")} count={Number(data.risks[0]?.total ?? 0)} tone="danger" />}
            {noNext.length > 0 && <Chip href="/projects?view=liste&status=actif" label={t("projectsDash.noNextMilestone")} count={noNext.length} tone="warn" />}
          </div>
        </Panel>

        <Panel id="projets-portefeuille" title={t("today.portfolio")} className="lg:col-span-2" link={{ href: "/projects?view=liste", label: t("common.seeAll") }}>
          <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {heat.slice(0, heat.length > SHOWN ? SHOWN - 1 : SHOWN).map((p) => (
              <HealthTile key={p.id} href={`/projects/${p.id}`} code={p.code} health={p.health} reason={p.reasons[0] ?? t(`today.health.${p.health}`)}
                title={`${p.code} · ${p.title}\n${t(`today.health.${p.health}`)}${p.reasons.length ? ` : ${p.reasons.join(", ")}` : ""}`} />
            ))}
            {heat.length > SHOWN && <li><Link href="/projects?view=liste" className="grid min-h-14 place-items-center rounded-lg border border-dashed border-border text-sm font-semibold text-muted hover:text-fg">
              +{heat.length - SHOWN + 1}</Link></li>}
          </ul>
          <Legend items={(["critique", "vigilance", "ok"] as const).map((h) => ({ label: t(`today.health.${h}`), className: HEALTH_DOT[h] }))} />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel id="projets-jalons" title={t("projectsDash.weeks")} link={{ href: "/projects/planning", label: t("common.open") }}>
          {weekMax === 0 ? <p className="text-sm text-muted">{t("projectsDash.weeksEmpty")}</p> : (
            <ol className="flex h-40 items-end gap-2" aria-label={t("projectsDash.weeksChart")}>
              {weeks.map((w, i) => (
                <li key={w.from} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                  title={t("projectsDash.weekTitle", { date: day(w.from), n: w.n })}>
                  <span className="text-xs font-semibold tabular-nums text-fg">{w.n || ""}</span>
                  <span className={cn("w-full rounded-t", i === 0 ? "bg-accent" : "bg-accent/45")}
                    style={{ height: w.n > 0 ? `${Math.max(6, (w.n / weekMax) * 100)}%` : "3px" }} aria-hidden />
                  <span className="truncate text-[11px] text-muted">{day(w.from)}</span>
                  <span className="sr-only">{t("projectsDash.weekTitle", { date: day(w.from), n: w.n })}</span>
                </li>
              ))}
            </ol>
          )}
          {lateMs.length > 0 && <p className="mt-2 text-sm text-danger">{t("projectsDash.lateMilestones", { n: lateMs.length })}</p>}
        </Panel>

        <Panel id="projets-types" title={t("projectsDash.byType")} link={{ href: "/projects?view=liste", label: t("common.seeAll") }}>
          <ul className="space-y-2" aria-label={t("projectsDash.byType")}>
            {byType.map((x) => (
              <li key={x.ty}>
                <Link href={`/projects?type=${x.ty}`} className="grid grid-cols-[7rem_1fr_2rem] items-center gap-2 text-sm hover:underline">
                  <span className="truncate text-muted">{t(`enums.projectType.${x.ty}`)}</span>
                  <span className="h-3 rounded-r bg-surface-2"><span className="block h-3 rounded-r bg-accent" style={{ width: `${Math.max(4, (x.n / typeMax) * 100)}%` }} /></span>
                  <span className="text-right tabular-nums text-fg">{x.n}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
