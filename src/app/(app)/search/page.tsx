import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Badge, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requireUser, dbAsCurrentUser } from "@/lib/auth/session";
import { toPrefixQuery } from "@/lib/queries/search";
import { cn } from "@/lib/utils";
import { SearchDashboard } from "./dashboard";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("search");
type Hit = { type: string; id: string; label: string; sub: string | null; href: string; rank: number };

/** Recherche globale : chaque sous-requête est filtrée par RLS (aucune fuite inter-tenant/projet). */
export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string; type?: string }> }) {
  await requireUser();
  const { q = "", type } = await searchParams;
  const t = await getTranslations();
  const tsq = q.trim().length >= 2 ? toPrefixQuery(q) : null;
  const hits: Hit[] = tsq ? await dbAsCurrentUser((tx) => tx<Hit[]>`
    WITH q AS (SELECT to_tsquery('simple', ${tsq}) AS q)
    (SELECT 'project' AS type, p.id, p.code || ' — ' || p.title AS label, p.status::text AS sub, '/projects/' || p.id AS href, ts_rank(p.search, q.q) AS rank
       FROM projects p, q WHERE p.search @@ q.q ORDER BY rank DESC LIMIT 10)
    UNION ALL
    (SELECT 'organization', o.id, o.name, o.city, '/resources/organizations/' || o.id, ts_rank(o.search, q.q)
       FROM organizations o, q WHERE o.search @@ q.q AND o.archived_at IS NULL ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'contact', c.id, concat_ws(' ', c.first_name, c.last_name), c.job_title, '/resources?tab=contacts&q=' || c.last_name, ts_rank(c.search, q.q)
       FROM contacts c, q WHERE c.search @@ q.q AND c.archived_at IS NULL ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'site', s.id, s.name, s.city, '/resources?tab=sites&q=' || s.name, ts_rank(s.search, q.q)
       FROM sites s, q WHERE s.search @@ q.q AND s.archived_at IS NULL ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'activity', a.id, coalesce(a.title, left(a.body, 120)), p.code, '/projects/' || a.project_id || '?tab=journal', ts_rank(a.search, q.q)
       FROM activities a JOIN projects p ON p.id = a.project_id, q WHERE a.search @@ q.q ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'action', a.id, a.title, p.code, coalesce('/projects/' || a.project_id || '?tab=actions', '/today'), ts_rank(a.search, q.q)
       FROM actions a LEFT JOIN projects p ON p.id = a.project_id, q WHERE a.search @@ q.q ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'equipment', e.id, e.code || ' — ' || e.designation, concat_ws(' · ', e.manufacturer, e.model, e.serial_number), '/biomedical/equipment/' || e.id, ts_rank(e.search, q.q)
       FROM equipment e, q WHERE e.search @@ q.q AND e.archived_at IS NULL ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'intervention', i.id, i.code || ' — ' || i.title, p.code, '/biomedical/interventions/' || i.id, ts_rank(i.search, q.q)
       FROM interventions i JOIN projects p ON p.id = i.project_id, q WHERE i.search @@ q.q ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'inbox', i.id, coalesce(i.subject, '—'), i.sender, CASE WHEN i.owner_id = app.current_user_id() THEN '/inbox/' || i.id ELSE '/projects/' || i.project_id || '?tab=documents' END, ts_rank(i.search, q.q)
       FROM inbox_items i, q WHERE i.search @@ q.q AND (i.owner_id = app.current_user_id() OR i.status = 'rattache') ORDER BY 6 DESC LIMIT 10)
    ORDER BY rank DESC`) : [];

  const byType = Object.entries(hits.reduce<Record<string, number>>((a, h) => ({ ...a, [h.type]: (a[h.type] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
  const shown = type && byType.some(([k]) => k === type) ? hits.filter((h) => h.type === type) : hits;
  const chip = (key: string | null, label: string, n: number) => {
    const active = key === null ? shown === hits : shown !== hits && key === type;
    return (
      <Link key={key ?? "all"} href={`/search?q=${encodeURIComponent(q)}${key ? `&type=${key}` : ""}`} aria-current={active ? "page" : undefined}
        className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm", active ? "border-accent bg-accent/10 font-medium text-fg" : "border-border bg-surface text-muted hover:text-fg")}>
        {label}<span className="min-w-5 rounded-full bg-surface-2 px-1.5 text-center text-xs font-bold text-fg">{n}</span>
      </Link>
    );
  };

  return (
    <>
      <PageHeader title={t("search.title")} />
      <form action="/search" className="mb-4" role="search">
        <input name="q" defaultValue={q} type="search" autoFocus aria-label={t("search.title")} placeholder={t("search.placeholder")}
          className="h-10 w-full max-w-2xl rounded-md border border-border bg-surface px-3 text-sm" />
      </form>
      {!q.trim() ? <SearchDashboard />
        : !tsq ? <p className="text-sm text-muted">{t("search.tooShort")}</p>
        : hits.length === 0 ? <EmptyState title={t("search.empty", { q })} />
        : (
          <>
            <p className="mb-2 text-sm text-muted">{t("common.results", { count: hits.length })}</p>
            <nav className="mb-3 flex flex-wrap gap-2" aria-label={t("searchDash.filterByType")}>
              {chip(null, t("searchDash.all"), hits.length)}
              {byType.map(([k, n]) => chip(k, t(`search.types.${k}`), n))}
            </nav>
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {shown.map((h) => (
                <li key={`${h.type}-${h.id}`}>
                  <Link href={h.href} className="flex items-center gap-3 px-3 py-2 hover:bg-surface-2">
                    <Badge tone="accent">{t(`search.types.${h.type}`)}</Badge>
                    <span className="min-w-0 flex-1 truncate font-medium">{h.label}</span>
                    {h.sub && <span className="truncate text-xs text-muted">{h.type === "project" ? t(`enums.projectStatus.${h.sub}`) : h.sub}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
    </>
  );
}
