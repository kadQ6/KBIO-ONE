import { getFormatter, getTranslations } from "next-intl/server";
import { Chip, FocusItem, MiniBars, Panel, StatTile } from "@/components/today/dashboard";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { addDays, monthBounds, trendPct, weekStart } from "@/lib/domain/today";

export type Itv = { id: string; code: string; title: string; status: string; day: string; types: string[]; hours: number | null; result: string | null; project: string };

/** Tuiles chiffrées du Terrain (2026-12-08) : interventions de l'utilisateur (responsable ou auteur), données serveur synchronisées. */
export async function loadField(userId: string) {
  const today = new Date().toISOString().slice(0, 10);
  const since = addDays(today, -7 * 12);
  return dbAsCurrentUser(async (tx) => {
    // CTE matérialisée : interventions de l'utilisateur d'abord, puis jointure projet
    const rows = await tx`WITH i AS MATERIALIZED (
        SELECT id, code, title, status, started_on, types, duration_hours, result, project_id FROM interventions
        WHERE (lead_id = ${userId} OR created_by = ${userId}) AND status <> 'annulee' AND (started_on >= ${since}::date OR status IN ('brouillon','terminee')))
      SELECT i.id, i.code, i.title, i.status, i.started_on::text AS day, i.types, i.duration_hours::float8 AS hours, i.result, p.code AS project
      FROM i JOIN projects p ON p.id = i.project_id ORDER BY i.started_on DESC LIMIT 1000`;
    return rows as unknown as Itv[];
  });
}

export async function FieldTiles({ rows, projectCount }: { rows: Itv[]; projectCount: number }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const today = new Date().toISOString().slice(0, 10);
  const mb = monthBounds(today);
  const done = rows.filter((r) => r.status === "terminee" || r.status === "validee");
  const thisMonth = done.filter((r) => r.day >= mb.monthStart && r.day <= today).length;
  const prevToDate = done.filter((r) => r.day >= mb.prevStart && r.day <= mb.prevSameDay).length;
  const trend = trendPct(thisMonth, prevToDate);
  const drafts = rows.filter((r) => r.status === "brouillon");
  const toValidate = rows.filter((r) => r.status === "terminee");
  const hours30 = done.filter((r) => r.day >= addDays(today, -29)).reduce((s, r) => s + (r.hours ?? 0), 0);
  const w0 = weekStart(today);
  const weeks = Array.from({ length: 8 }, (_, k) => addDays(w0, -7 * (7 - k)));
  const perWeek = (w: string) => done.filter((r) => r.day >= w && r.day < addDays(w, 7)).length;
  const wLabel = (w: string) => fmt.dateTime(new Date(`${w}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });

  return (
    <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatTile label={t("fieldDash.month")} value={String(thisMonth)} sub={t("fieldDash.monthSub")}
        trend={trend === null ? null : { text: t("fieldDash.vsLastMonth", { pct: trend > 0 ? `+${trend}` : String(trend) }), tone: "neutral" }}>
        <MiniBars label={t("fieldDash.weeksChart")} points={weeks.map((w) => ({ key: w, label: wLabel(w), value: perWeek(w), title: t("fieldDash.weekTitle", { date: wLabel(w), n: perWeek(w) }) }))} />
      </StatTile>
      <StatTile label={t("fieldDash.drafts")} value={String(drafts.length)} href="#terrain-focus"
        sub={drafts.length > 0 ? t("fieldDash.draftsSub") : t("fieldDash.none")}
        trend={drafts.length > 0 ? { text: t("fieldDash.toFinish"), tone: "warn" } : null} />
      <StatTile label={t("fieldDash.toValidate")} value={String(toValidate.length)} href="#terrain-focus" sub={t("fieldDash.toValidateSub")} />
      <StatTile label={t("fieldDash.hours")} value={fmt.number(hours30, { maximumFractionDigits: 1 })} sub={t("fieldDash.hoursSub", { n: projectCount })} />
    </div>
  );
}

export async function FieldPanels({ rows }: { rows: Itv[] }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const today = new Date().toISOString().slice(0, 10);
  const open = rows.filter((r) => r.status === "brouillon" || r.status === "terminee")
    .sort((a, b) => (a.status === b.status ? a.day.localeCompare(b.day) : a.status === "brouillon" ? -1 : 1));
  const focus = open.slice(0, 6);
  const d90 = addDays(today, -89);
  const recent = rows.filter((r) => r.day >= d90 && r.status !== "brouillon");
  const byType = Object.entries(recent.reduce<Record<string, number>>((a, r) => { for (const ty of r.types) a[ty] = (a[ty] ?? 0) + 1; return a; }, {}))
    .sort((a, b) => b[1] - a[1]);
  const typeMax = Math.max(...byType.map(([, n]) => n), 0);
  const nonConf = recent.filter((r) => r.result === "non_conforme").length;
  const withRes = recent.filter((r) => r.result === "conforme_reserves").length;
  const dLabel = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });

  return (
    <div className="mt-6 grid gap-4 lg:grid-cols-5">
      <Panel id="terrain-focus" title={t("field.mine")} className="lg:col-span-3" link={{ href: "/biomedical?view=interventions", label: t("common.seeAll") }}>
        {focus.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
            <p className="font-medium">{t("fieldDash.focusEmpty")}</p></div>
        ) : (
          <ol className="space-y-2">
            {focus.map((r) => (
              <FocusItem key={r.id} kind={r.status === "brouillon" ? "action" : "intervention"} title={r.title} href={`/biomedical/interventions/${r.id}`}
                cta={r.status === "brouillon" ? t("fieldDash.cta.finish") : t("fieldDash.cta.open")}
                sub={`${r.code} · ${r.project} · ${dLabel(r.day)} · ${t(`enums.interventionStatus.${r.status}`)}`} />
            ))}
          </ol>
        )}
        {open.length > focus.length && <div className="mt-3 flex flex-wrap gap-2"><Chip href="/biomedical?view=interventions" label={t("fieldDash.more")} count={open.length - focus.length} tone="neutral" /></div>}
      </Panel>
      <Panel id="terrain-types" title={t("fieldDash.byType")} className="lg:col-span-2">
        {byType.length === 0 ? <p className="text-sm text-muted">{t("fieldDash.noRecent")}</p> : <>
          <ul className="space-y-2" aria-label={t("fieldDash.byTypeChart")}>
            {byType.map(([k, n]) => (
              <li key={k} className="text-sm" title={`${t(`enums.interventionType.${k}`)} : ${n}`}>
                <div className="flex justify-between gap-2"><span className="min-w-0 truncate text-fg">{t(`enums.interventionType.${k}`)}</span><span className="tabular-nums text-fg">{n}</span></div>
                <span className="mt-1 block h-2.5 rounded-r bg-surface-2"><span className="block h-2.5 rounded-r bg-accent" style={{ width: `${typeMax > 0 ? Math.max(3, (n / typeMax) * 100) : 0}%` }} /></span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted">{t("fieldDash.resultsSub", { reserves: withRes, nc: nonConf })}</p>
        </>}
      </Panel>
    </div>
  );
}
