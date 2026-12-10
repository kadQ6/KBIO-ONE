import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { MiniBars, Panel, StatTile } from "@/components/today/dashboard";
import { Badge } from "@/components/ui/feedback";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { addDays } from "@/lib/domain/today";
import { serverToday } from "@/lib/time/server";

/** Liste de chaque type consultable (lien « Tout voir »). */
const TYPE_HREF: Record<string, string> = {
  project: "/projects?view=liste", equipment: "/biomedical?view=parc", intervention: "/biomedical?view=interventions", action: "/today?vue=tout",
  organization: "/resources?tab=organizations", contact: "/resources?tab=contacts", site: "/resources?tab=sites", inbox: "/inbox?view=a_traiter",
};

/**
 * Recherche — tableau de bord sans requête (2026-12-08) : volume consultable par type (sous RLS : ce que l'utilisateur peut voir),
 * modifications récentes (14 j) et derniers éléments modifiés. Aucune donnée hors droits.
 */
export async function SearchDashboard() {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const today = await serverToday();
  const d14 = addDays(today, -13), d7 = addDays(today, -6);

  const data = await dbAsCurrentUser(async (tx, u) => {
    const [c] = await tx`SELECT
        (SELECT count(*)::int FROM projects WHERE archived_at IS NULL) AS project,
        (SELECT count(*)::int FROM equipment WHERE archived_at IS NULL) AS equipment,
        (SELECT count(*)::int FROM interventions WHERE status <> 'annulee') AS intervention,
        (SELECT count(*)::int FROM actions WHERE status NOT IN ('faite','annulee')) AS action,
        (SELECT count(*)::int FROM organizations WHERE archived_at IS NULL) AS organization,
        (SELECT count(*)::int FROM contacts WHERE archived_at IS NULL) AS contact,
        (SELECT count(*)::int FROM sites WHERE archived_at IS NULL) AS site,
        (SELECT count(*)::int FROM inbox_items WHERE owner_id = ${u.userId}) AS inbox`;
    // Modifications récentes : chaque sous-requête est filtrée par date avant agrégation (RLS évaluée sur peu de lignes)
    const recent = await tx`SELECT * FROM (
        (SELECT 'project' AS type, id, code || ' — ' || title AS label, '/projects/' || id AS href, updated_at FROM projects WHERE updated_at >= ${d14}::date ORDER BY updated_at DESC LIMIT 200)
        UNION ALL (SELECT 'equipment', id, code || ' — ' || designation, '/biomedical/equipment/' || id, updated_at FROM equipment WHERE updated_at >= ${d14}::date ORDER BY updated_at DESC LIMIT 200)
        UNION ALL (SELECT 'intervention', id, code || ' — ' || title, '/biomedical/interventions/' || id, updated_at FROM interventions WHERE updated_at >= ${d14}::date ORDER BY updated_at DESC LIMIT 200)
        UNION ALL (SELECT 'organization', id, name, '/resources?tab=organizations&q=' || name, updated_at FROM organizations WHERE updated_at >= ${d14}::date ORDER BY updated_at DESC LIMIT 200)
        UNION ALL (SELECT 'contact', id, concat_ws(' ', first_name, last_name), '/resources?tab=contacts&q=' || last_name, updated_at FROM contacts WHERE updated_at >= ${d14}::date ORDER BY updated_at DESC LIMIT 200)
        UNION ALL (SELECT 'site', id, name, '/resources?tab=sites&q=' || name, updated_at FROM sites WHERE updated_at >= ${d14}::date ORDER BY updated_at DESC LIMIT 200)
      ) r ORDER BY updated_at DESC`;
    return { counts: c as Record<string, number>, recent };
  });

  const counts = Object.entries(data.counts).map(([k, n]) => ({ key: k, n: Number(n) })).sort((a, b) => b.n - a.n);
  const total = counts.reduce((s, c) => s + c.n, 0);
  const max = Math.max(...counts.map((c) => c.n), 0);
  const day = (v: unknown) => new Date(String(v)).toISOString().slice(0, 10);
  const days = Array.from({ length: 14 }, (_, k) => addDays(d14, k));
  const perDay = (d: string) => data.recent.filter((r) => day(r.updated_at) === d).length;
  const last7 = data.recent.filter((r) => day(r.updated_at) >= d7).length;
  const dayLabel = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });
  const n = (k: string) => Number(data.counts[k] ?? 0);

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("searchDash.total")} value={fmt.number(total)} sub={t("searchDash.totalSub")} />
        <StatTile label={t("searchDash.projects")} value={fmt.number(n("project"))} href={TYPE_HREF.project} sub={t("searchDash.actions", { n: n("action") })} />
        <StatTile label={t("searchDash.equipment")} value={fmt.number(n("equipment"))} href={TYPE_HREF.equipment} sub={t("searchDash.interventions", { n: n("intervention") })} />
        <StatTile label={t("searchDash.changes")} value={fmt.number(last7)} sub={t("searchDash.changesSub")}>
          <MiniBars label={t("searchDash.changesChart")} points={days.map((d) => ({ key: d, label: dayLabel(d), value: perDay(d), title: `${dayLabel(d)} : ${perDay(d)}` }))} />
        </StatTile>
      </div>
      <div className="grid gap-4 lg:grid-cols-5">
        <Panel id="recherche-recents" title={t("searchDash.recent")} className="lg:col-span-3">
          {data.recent.length === 0 ? <p className="text-sm text-muted">{t("searchDash.noRecent")}</p> : (
            <ul className="divide-y divide-border text-sm">
              {data.recent.slice(0, 8).map((r) => (
                <li key={`${r.type}-${r.id}`}>
                  <Link href={String(r.href)} className="flex items-center gap-3 py-2 hover:bg-surface-2">
                    <Badge tone="accent">{t(`search.types.${r.type}`)}</Badge>
                    <span className="min-w-0 flex-1 truncate font-medium text-fg">{String(r.label)}</span>
                    <span className="shrink-0 text-xs text-muted">{fmt.dateTime(new Date(String(r.updated_at)), { dateStyle: "medium" })}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel id="recherche-types" title={t("searchDash.byType")} className="lg:col-span-2">
          <ul className="space-y-2" aria-label={t("searchDash.byTypeChart")}>
            {counts.map((c) => (
              <li key={c.key} className="text-sm" title={`${t(`search.types.${c.key}`)} : ${c.n}`}>
                <Link href={TYPE_HREF[c.key] ?? "/search"} className="flex justify-between gap-2 hover:underline">
                  <span className="text-fg">{t(`search.types.${c.key}`)}</span><span className="tabular-nums text-fg">{fmt.number(c.n)}</span></Link>
                <span className="mt-1 block h-2.5 rounded-r bg-surface-2">
                  {c.n > 0 && <span className="block h-2.5 rounded-r bg-accent" style={{ width: `${max > 0 ? Math.max(3, (c.n / max) * 100) : 0}%` }} />}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted">{t("searchDash.byTypeSub")}</p>
        </Panel>
      </div>
    </>
  );
}
