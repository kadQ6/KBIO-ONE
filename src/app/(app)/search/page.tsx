import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Badge, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requireUser, dbAsCurrentUser } from "@/lib/auth/session";
import { toPrefixQuery } from "@/lib/queries/search";

export const metadata = { title: "Recherche" };
type Hit = { type: string; id: string; label: string; sub: string | null; href: string; rank: number };

/** Recherche globale : chaque sous-requête est filtrée par RLS (aucune fuite inter-tenant/projet). */
export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requireUser();
  const { q = "" } = await searchParams;
  const t = await getTranslations();
  const tsq = q.trim().length >= 2 ? toPrefixQuery(q) : null;
  const hits: Hit[] = tsq ? await dbAsCurrentUser((tx) => tx<Hit[]>`
    WITH q AS (SELECT to_tsquery('simple', ${tsq}) AS q)
    (SELECT 'project' AS type, p.id, p.code || ' — ' || p.title AS label, p.status::text AS sub, '/projects/' || p.id AS href, ts_rank(p.search, q.q) AS rank
       FROM projects p, q WHERE p.search @@ q.q ORDER BY rank DESC LIMIT 10)
    UNION ALL
    (SELECT 'opportunity', o.id, o.code || ' — ' || o.title, o.stage::text, '/business/' || o.id, ts_rank(o.search, q.q)
       FROM opportunities o, q WHERE o.search @@ q.q AND o.archived_at IS NULL ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'tender', t.id, coalesce(t.reference || ' — ', '') || left(t.object, 120), o.code, '/business/' || t.opportunity_id || '?tab=ao', ts_rank(t.search, q.q)
       FROM tenders t JOIN opportunities o ON o.id = t.opportunity_id, q WHERE t.search @@ q.q ORDER BY 6 DESC LIMIT 10)
    UNION ALL
    (SELECT 'organization', o.id, o.name, o.city, '/resources?tab=organizations&q=' || o.name, ts_rank(o.search, q.q)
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
    ORDER BY rank DESC`) : [];

  return (
    <>
      <PageHeader title={t("search.title")} />
      <form action="/search" className="mb-4" role="search">
        <input name="q" defaultValue={q} type="search" autoFocus aria-label={t("search.title")} placeholder={t("search.placeholder")}
          className="h-10 w-full max-w-2xl rounded-md border border-border bg-surface px-3 text-sm" />
      </form>
      {!tsq ? <p className="text-sm text-muted">{t("search.tooShort")}</p>
        : hits.length === 0 ? <EmptyState title={t("search.empty", { q })} />
        : (
          <>
            <p className="mb-2 text-sm text-muted">{t("common.results", { count: hits.length })}</p>
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {hits.map((h) => (
                <li key={`${h.type}-${h.id}`}>
                  <Link href={h.href} className="flex items-center gap-3 px-3 py-2 hover:bg-surface-2">
                    <Badge tone="accent">{t(`search.types.${h.type}`)}</Badge>
                    <span className="min-w-0 flex-1 truncate font-medium">{h.label}</span>
                    {h.sub && <span className="truncate text-xs text-muted">{h.type === "project" ? t(`enums.projectStatus.${h.sub}`) : h.type === "opportunity" ? t(`enums.oppStage.${h.sub}`) : h.sub}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
    </>
  );
}
