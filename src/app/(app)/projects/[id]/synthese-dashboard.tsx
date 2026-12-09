import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Chip, FocusItem, MiniBars, Panel, Ring, StatTile, type FocusKind } from "@/components/today/dashboard";
import type { Tx } from "@/lib/db";
import { addDays, weekStart } from "@/lib/domain/today";
import { cn } from "@/lib/utils";

/** Risque critique : criticité (probabilité × impact) ≥ 15, même seuil que « Aujourd'hui ». */
const CRITICAL = 15;
/** Jalons « proches » : échéance dans ce délai (jours). */
const SOON_DAYS = 14;

/** Données du tableau de bord de la fiche projet (onglet Synthèse) — RLS du projet. */
export async function loadProjectDashboard(tx: Tx, id: string, today: string) {
  const since = addDays(weekStart(today), -7 * 7);
  const [milestones, actions, risks, reservations, journal] = await Promise.all([
    tx`SELECT id, title, status, due_date::text AS due FROM milestones WHERE project_id = ${id} AND status <> 'annule' ORDER BY due_date`,
    tx`SELECT a.id, a.title, a.status, a.priority, a.due_date::text AS due, u.full_name AS owner FROM actions a LEFT JOIN users u ON u.id = a.owner_id
      WHERE a.project_id = ${id} AND a.status IN ('a_faire','en_cours','bloquee') ORDER BY a.due_date NULLS LAST, a.priority LIMIT 500`,
    tx`SELECT id, title, criticity FROM risks WHERE project_id = ${id} AND status <> 'clos' ORDER BY criticity DESC`,
    tx`SELECT id, title, created_at FROM reservations WHERE project_id = ${id} AND status <> 'levee' AND is_blocking ORDER BY created_at`,
    tx`SELECT occurred_on::text AS day, count(*)::int AS n FROM activities WHERE project_id = ${id} AND occurred_on >= ${since}::date GROUP BY 1`,
  ]);
  return { milestones, actions, risks, reservations, journal };
}
export type ProjectDashboardData = Awaited<ReturnType<typeof loadProjectDashboard>>;

/**
 * Fiche projet — tableau de bord (2026-12-09) : avancement des jalons, actions ouvertes (en retard), risques et réserves bloquantes,
 * activité du journal (8 semaines) ; « À faire maintenant » (réserves bloquantes, jalons dépassés, actions en retard, risques critiques)
 * et échéancier des prochains jalons. Données réelles du projet.
 */
export async function ProjectDashboard({ id, data, today }: { id: string; data: ProjectDashboardData; today: string }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const days = (iso: string) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`)) / 86_400_000);
  const tab = (x: string) => `/projects/${id}?tab=${x}`;

  const ms = data.milestones;
  const reached = ms.filter((m) => m.status === "atteint").length;
  const pending = ms.filter((m) => m.status !== "atteint");
  const lateMs = pending.filter((m) => String(m.due) < today);
  const nextMs = pending.find((m) => String(m.due) >= today);
  const lateActions = data.actions.filter((a) => a.due && String(a.due) < today);
  const blockedActions = data.actions.filter((a) => a.status === "bloquee");
  const critical = data.risks.filter((r) => Number(r.criticity) >= CRITICAL);
  const w0 = weekStart(today);
  const weeks = Array.from({ length: 8 }, (_, k) => addDays(w0, -7 * (7 - k)));
  const perWeek = (w: string) => data.journal.filter((j) => String(j.day) >= w && String(j.day) < addDays(w, 7)).reduce((s, j) => s + Number(j.n), 0);
  const last30 = data.journal.filter((j) => String(j.day) >= addDays(today, -29)).reduce((s, j) => s + Number(j.n), 0);
  const wLabel = (w: string) => fmt.dateTime(new Date(`${w}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const candidates: Focus[] = [
    ...data.reservations.map((r) => ({ key: `r-${r.id}`, kind: "reservation" as const, title: String(r.title), href: tab("risques"), cta: t("projectDash.cta.lift"),
      sub: t("projectDash.blockingSince", { date: fmt.dateTime(new Date(String(r.created_at)), { dateStyle: "medium" }) }) })),
    ...lateMs.map((m) => ({ key: `m-${m.id}`, kind: "milestone" as const, title: String(m.title), href: tab("planning"), cta: t("projectDash.cta.replan"),
      sub: t("projectDash.lateBy", { date: d(String(m.due)), days: days(String(m.due)) }) })),
    ...lateActions.map((a) => ({ key: `a-${a.id}`, kind: "action" as const, title: String(a.title), href: tab("actions"), cta: t("projectDash.cta.handle"),
      sub: [a.owner ? String(a.owner) : null, t("projectDash.lateBy", { date: d(String(a.due)), days: days(String(a.due)) })].filter(Boolean).join(" · ") })),
    ...critical.map((r) => ({ key: `k-${r.id}`, kind: "risk" as const, title: String(r.title), href: tab("risques"), cta: t("projectDash.cta.mitigate"),
      sub: t("projectDash.criticity", { n: Number(r.criticity) }) })),
  ];
  const focus = candidates.slice(0, 5);
  const upcoming = pending.slice(0, 6);

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("projectDash.milestones")} value={ms.length ? `${reached}/${ms.length}` : "—"} href={tab("planning")}
          sub={nextMs ? t("projectDash.next", { title: String(nextMs.title), date: d(String(nextMs.due)) }) : t("projects.noMilestone")}
          trend={lateMs.length > 0 ? { text: t("projectDash.late", { n: lateMs.length }), tone: "danger" } : null}>
          {ms.length > 0 && <Ring value={reached} max={ms.length} label={t("projectDash.milestonesRing", { reached, total: ms.length })} />}
        </StatTile>
        <StatTile label={t("projects.openActions")} value={String(data.actions.length)} href={tab("actions")}
          sub={blockedActions.length ? t("projectDash.blocked", { n: blockedActions.length }) : t("projectDash.noBlocked")}
          trend={lateActions.length > 0 ? { text: t("projectDash.late", { n: lateActions.length }), tone: "danger" } : null} />
        <StatTile label={t("projectDash.risks")} value={String(data.risks.length)} href={tab("risques")}
          sub={t("projectDash.critical", { n: critical.length })}
          trend={data.reservations.length > 0 ? { text: t("projectDash.blocking", { n: data.reservations.length }), tone: "danger" } : null} />
        <StatTile label={t("projectDash.activity")} value={String(last30)} href={tab("journal")} sub={t("projectDash.activitySub")}>
          <MiniBars label={t("projectDash.activityChart")} points={weeks.map((w) => ({ key: w, label: wLabel(w), value: perWeek(w), title: t("projectDash.weekTitle", { date: wLabel(w), n: perWeek(w) }) }))} />
        </StatTile>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel id="projet-focus" title={t("projectDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("projectDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
          {candidates.length > focus.length && (
            <div className="mt-3 flex flex-wrap gap-2">
              {lateActions.length > 0 && <Chip href={tab("actions")} label={t("projectDash.chipActions")} count={lateActions.length} tone="danger" />}
              {critical.length > 0 && <Chip href={tab("risques")} label={t("projectDash.chipRisks")} count={critical.length} tone="warn" />}
            </div>
          )}
        </Panel>
        <Panel id="projet-jalons" title={t("projectDash.schedule")} className="lg:col-span-2" link={{ href: tab("planning"), label: t("common.seeAll") }}>
          {upcoming.length === 0 ? <p className="text-sm text-muted">{t("projects.noMilestone")}</p> : (
            <ol className="space-y-2 text-sm">
              {upcoming.map((m) => {
                const due = String(m.due);
                const late = due < today, soon = !late && due <= addDays(today, SOON_DAYS);
                return (
                  <li key={String(m.id)} className="flex items-center gap-3">
                    <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", late ? "bg-danger" : soon ? "bg-warn" : "bg-accent/40")} aria-hidden />
                    <Link href={tab("planning")} className="min-w-0 flex-1 truncate text-fg hover:underline">{String(m.title)}</Link>
                    <span className={cn("shrink-0 text-xs tabular-nums", late ? "font-semibold text-danger" : "text-muted")}>{d(due)}{late ? ` · ${t("projectDash.lateShort")}` : ""}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </Panel>
      </div>
    </>
  );
}
