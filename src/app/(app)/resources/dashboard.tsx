import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Chip, FocusItem, Legend, Panel, Segments, StatTile, type FocusKind } from "@/components/today/dashboard";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { addDays } from "@/lib/domain/today";
import { serverToday } from "@/lib/time/server";

/** Contrats se terminant dans ce délai (jours) : à prolonger ou à clôturer. */
const CONTRACT_SOON_DAYS = 45;
/** Missions prévues (non confirmées) commençant dans ce délai (jours). */
const MISSION_SOON_DAYS = 14;
/** Charge du mois : sous-employé (< 50 %), normal (50–100 %), surchargé (> 100 %). Une teinte, du clair au foncé ; surcharge en couleur d'alerte. */
const LOAD = [
  { key: "under", className: "bg-accent/35" }, { key: "normal", className: "bg-accent" }, { key: "over", className: "bg-danger" },
] as const;

/**
 * Ressources — tableau de bord (2026-12-08) : annuaire (organisations, contacts, sites, qualité des fiches), équipe (droits RH :
 * effectif, charge du mois, fins de contrat, missions à confirmer) et documents récents. Données réelles visibles par l'utilisateur.
 */
export async function ResourcesDashboard({ hrView }: { hrView: boolean }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const today = await serverToday();
  const month = `${today.slice(0, 7)}-01`;
  const d30 = addDays(today, -29);

  const data = await dbAsCurrentUser(async (tx) => {
    const [dir] = await tx`SELECT
        (SELECT count(*)::int FROM organizations WHERE archived_at IS NULL) AS orgs,
        (SELECT count(*)::int FROM organizations WHERE archived_at IS NULL AND created_at >= ${d30}::date) AS orgs_new,
        (SELECT count(*)::int FROM contacts WHERE archived_at IS NULL) AS contacts,
        (SELECT count(*)::int FROM contacts WHERE archived_at IS NULL AND coalesce(btrim(email), '') = '' AND coalesce(btrim(phone), '') = '') AS contacts_unreachable,
        (SELECT count(*)::int FROM sites WHERE archived_at IS NULL) AS sites,
        (SELECT count(*)::int FROM sites s WHERE s.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM locations l WHERE l.site_id = s.id AND l.archived_at IS NULL)) AS sites_bare`;
    const kinds = await tx`SELECT k, count(*)::int AS n FROM organizations, unnest(kinds) k WHERE archived_at IS NULL GROUP BY k ORDER BY n DESC`;
    const unreachable = await tx`SELECT c.id, c.first_name, c.last_name, o.name AS org FROM contacts c LEFT JOIN organizations o ON o.id = c.organization_id
      WHERE c.archived_at IS NULL AND coalesce(btrim(c.email), '') = '' AND coalesce(btrim(c.phone), '') = '' ORDER BY c.created_at DESC LIMIT 5`;
    const orphanOrgs = await tx`SELECT o.id, o.name FROM organizations o WHERE o.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.organization_id = o.id AND c.archived_at IS NULL) ORDER BY o.created_at DESC LIMIT 5`;
    const docs = await tx`SELECT * FROM (
        SELECT 'piece' AS kind, a.document_id::text AS id, a.filename AS title, i.received_at AS at, p.code
          FROM inbox_attachments a JOIN inbox_items i ON i.id = a.inbox_item_id JOIN projects p ON p.id = i.project_id
          WHERE i.status = 'rattache' AND a.document_id IS NOT NULL
        UNION ALL
        SELECT 'pv', r.document_id::text, iv.code || ' · PV ' || r.report_no, r.created_at, p.code
          FROM intervention_reports r JOIN interventions iv ON iv.id = r.intervention_id JOIN projects p ON p.id = iv.project_id
        UNION ALL
        SELECT 'lien', l.url, l.title, l.created_at, p.code FROM external_links l JOIN projects p ON p.id = l.project_id
      ) d ORDER BY d.at DESC LIMIT 5`;
    const [docs30] = await tx`SELECT
        (SELECT count(*)::int FROM inbox_attachments a JOIN inbox_items i ON i.id = a.inbox_item_id WHERE i.status = 'rattache' AND a.document_id IS NOT NULL AND i.received_at >= ${d30}::date)
      + (SELECT count(*)::int FROM intervention_reports r WHERE r.created_at >= ${d30}::date)
      + (SELECT count(*)::int FROM external_links l WHERE l.project_id IS NOT NULL AND l.created_at >= ${d30}::date) AS n`;
    const people = hrView ? await tx`SELECT p.id, p.full_name, p.end_on::text AS end_on,
        (SELECT coalesce(sum(percent), 0)::float8 FROM hr_allocations a WHERE a.person_id = p.id AND a.month = ${month}::date) AS load
      FROM hr_people p WHERE p.archived_at IS NULL AND (p.end_on IS NULL OR p.end_on >= ${today}::date) AND (p.start_on IS NULL OR p.start_on <= ${addDays(today, 30)}::date)
      ORDER BY p.full_name LIMIT 1000` : [];
    const missions = hrView ? await tx`SELECT m.id, m.person_id, m.destination, m.start_on::text AS start_on, p.full_name FROM hr_missions m JOIN hr_people p ON p.id = m.person_id
      WHERE m.status = 'prevue' AND m.start_on BETWEEN ${today}::date AND ${addDays(today, MISSION_SOON_DAYS)}::date ORDER BY m.start_on LIMIT 10` : [];
    return { dir, kinds, unreachable, orphanOrgs, docs, docs30: Number(docs30?.n ?? 0), people, missions };
  });

  const dir = data.dir!;
  const dLabel = (iso: string) => fmt.dateTime(new Date(`${iso.slice(0, 10)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const people = data.people.map((p) => ({ id: String(p.id), name: String(p.full_name), end: p.end_on ? String(p.end_on) : null, load: Number(p.load) }));
  const over = people.filter((p) => p.load > 100);
  const endingSoon = people.filter((p) => p.end && p.end <= addDays(today, CONTRACT_SOON_DAYS));
  const avgLoad = people.length ? Math.round(people.reduce((s, p) => s + p.load, 0) / people.length) : 0;
  const loadParts = { under: people.filter((p) => p.load < 50).length, normal: people.filter((p) => p.load >= 50 && p.load <= 100).length, over: over.length };

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const candidates: Focus[] = [
    ...over.map((p) => ({ key: `o-${p.id}`, kind: "risk" as const, title: p.name, href: `/resources/hr/${p.id}`, cta: t("resourcesDash.cta.rebalance"),
      sub: t("resourcesDash.overLine", { pct: Math.round(p.load) }) })),
    ...data.missions.map((m) => ({ key: `m-${m.id}`, kind: "business" as const, title: `${m.full_name} · ${m.destination}`, href: `/resources/hr/${m.person_id}`,
      cta: t("resourcesDash.cta.confirm"), sub: t("resourcesDash.missionLine", { date: dLabel(String(m.start_on)) }) })),
    ...endingSoon.map((p) => ({ key: `e-${p.id}`, kind: "milestone" as const, title: p.name, href: `/resources/hr/${p.id}`, cta: t("resourcesDash.cta.review"),
      sub: t("resourcesDash.contractLine", { date: dLabel(p.end!) }) })),
    ...data.unreachable.map((c) => {
      const name = `${c.first_name ?? ""} ${c.last_name ?? ""}`.trim();
      return { key: `c-${c.id}`, kind: "action" as const, title: name, href: `/resources?tab=contacts&q=${encodeURIComponent(name)}`, cta: t("resourcesDash.cta.complete"),
        sub: [c.org ? String(c.org) : null, t("resourcesDash.noReach")].filter(Boolean).join(" · ") };
    }),
    ...data.orphanOrgs.map((o) => ({ key: `g-${o.id}`, kind: "action" as const, title: String(o.name), href: `/resources?tab=organizations&q=${encodeURIComponent(String(o.name))}`,
      cta: t("resourcesDash.cta.addContact"), sub: t("resourcesDash.noContact") })),
  ];
  const focus = candidates.slice(0, 5);
  const kindMax = Math.max(...data.kinds.map((k) => Number(k.n)), 0);

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("resources.organizations")} value={String(dir.orgs)} href="/resources?tab=organizations" sub={t("resourcesDash.newOrgs", { n: dir.orgs_new })} />
        <StatTile label={t("resources.contacts")} value={String(dir.contacts)} href="/resources?tab=contacts"
          sub={t("resourcesDash.contactsSub")}
          trend={dir.contacts_unreachable > 0 ? { text: t("resourcesDash.unreachable", { n: dir.contacts_unreachable }), tone: "warn" } : null} />
        <StatTile label={t("resources.sites")} value={String(dir.sites)} href="/resources?tab=sites"
          sub={dir.sites_bare > 0 ? t("resourcesDash.sitesBare", { n: dir.sites_bare }) : t("resourcesDash.sitesOk")} />
        {hrView ? (
          <StatTile label={t("resourcesDash.team")} value={String(people.length)} href="/resources?tab=hr"
            sub={t("resourcesDash.avgLoad", { pct: avgLoad })}
            trend={over.length > 0 ? { text: t("resourcesDash.overloaded", { n: over.length }), tone: "danger" } : null} />
        ) : (
          <StatTile label={t("resourcesDash.docs30")} value={String(data.docs30)} href="/resources?tab=documents" sub={t("resourcesDash.docsSub")} />
        )}
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel id="ressources-focus" title={t("resourcesDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("resourcesDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
          {candidates.length > focus.length && (
            <div className="mt-3 flex flex-wrap gap-2">
              {dir.contacts_unreachable > 0 && <Chip href="/resources?tab=contacts" label={t("resourcesDash.chipUnreachable")} count={dir.contacts_unreachable} tone="warn" />}
              {hrView && endingSoon.length > 0 && <Chip href="/resources?tab=hr" label={t("resourcesDash.chipContracts")} count={endingSoon.length} tone="neutral" />}
            </div>
          )}
        </Panel>

        <Panel id="ressources-types" title={t("resourcesDash.byKind")} className="lg:col-span-2" link={{ href: "/resources?tab=organizations", label: t("common.seeAll") }}>
          {data.kinds.length === 0 ? <p className="text-sm text-muted">{t("resources.emptyOrganizations")}</p> : <>
            <ul className="space-y-2" aria-label={t("resourcesDash.byKindChart")}>
              {data.kinds.map((k) => (
                <li key={String(k.k)} className="text-sm" title={`${t(`enums.orgKind.${k.k}`)} : ${k.n}`}>
                  <Link href={`/resources?tab=organizations&kind=${k.k}`} className="flex justify-between gap-2 hover:underline">
                    <span className="min-w-0 truncate text-fg">{t(`enums.orgKind.${k.k}`)}</span><span className="tabular-nums text-fg">{Number(k.n)}</span></Link>
                  <span className="mt-1 block h-2.5 rounded-r bg-surface-2">
                    <span className="block h-2.5 rounded-r bg-accent" style={{ width: `${kindMax > 0 ? Math.max(3, (Number(k.n) / kindMax) * 100) : 0}%` }} /></span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted">{t("resourcesDash.byKindSub")}</p>
          </>}
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel id="ressources-docs" title={t("resourcesDash.recentDocs")} className={hrView ? "lg:col-span-3" : "lg:col-span-5"} link={{ href: "/resources?tab=documents", label: t("common.seeAll") }}>
          {data.docs.length === 0 ? <p className="text-sm text-muted">{t("resources.documentsEmpty")}</p> : (
            <ul className="divide-y divide-border text-sm">
              {data.docs.map((d) => (
                <li key={`${d.kind}-${d.id}`} className="flex items-center gap-3 py-2">
                  <a href={d.kind === "lien" ? String(d.id) : `/documents/${d.id}`} {...(d.kind === "lien" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                    className="min-w-0 flex-1 truncate font-medium text-fg hover:underline">{String(d.title)}</a>
                  <span className="shrink-0 text-xs text-muted">{t(`resources.docKind.${d.kind}`)} · <span className="font-mono">{String(d.code)}</span> · {dLabel(new Date(String(d.at)).toISOString())}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        {hrView && (
          <Panel id="ressources-charge" title={t("resourcesDash.loadTitle")} className="lg:col-span-2" link={{ href: "/resources?tab=hr", label: t("common.seeAll") }}>
            {people.length === 0 ? <p className="text-sm text-muted">{t("resourcesDash.noTeam")}</p> : <>
              <Segments label={t("resourcesDash.loadChart")} parts={LOAD.map((l) => ({ key: l.key, value: loadParts[l.key], className: l.className, title: `${t(`resourcesDash.load.${l.key}`)} : ${loadParts[l.key]}` }))} />
              <Legend items={LOAD.map((l) => ({ label: `${t(`resourcesDash.load.${l.key}`)} (${loadParts[l.key]})`, className: l.className }))} />
              <p className="mt-2 text-xs text-muted">{t("resourcesDash.loadSub")}</p>
            </>}
          </Panel>
        )}
      </div>
    </>
  );
}
