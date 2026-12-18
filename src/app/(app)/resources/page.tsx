import Link from "next/link";
import { OrgLink } from "@/components/ui/org-link";
import { getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { ArchiveToggle } from "@/components/records/archive-toggle";
import { Badge, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { getFormatter } from "next-intl/server";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { ORG_KINDS } from "@/lib/domain/enums";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";
import { ViewTabs } from "@/components/ui/view-tabs";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess } from "@/lib/data-io/engine";
import { LocationsPanel } from "./locations-panel";
import { ClientsTab } from "./clients-tab";
import { loadClients } from "@/lib/queries/clients";
import { HrTab, loadHrTab } from "./hr-tab";
import { ResourcesDashboard } from "./dashboard";
import { DocumentsDashboard } from "./documents-dashboard";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("resources");
type Tab = "tableau" | "clients" | "organizations" | "contacts" | "sites" | "hr" | "documents";
type SP = { tab?: string; q?: string; kind?: string; archived?: string; page?: string; new?: string; month?: string; from?: string; to?: string };
const monthParam = (v: string | undefined, fallback: string) => (v && /^\d{4}-\d{2}/.test(v) ? `${v.slice(0, 7)}-01` : fallback);

export default async function ResourcesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("resources.view");
  const sp = await searchParams;
  const hrView = can(user.role, "hr.view");
  const tab: Tab = sp.tab === "tableau" ? "tableau" : sp.tab === "clients" || sp.tab === "contacts" || sp.tab === "sites" || sp.tab === "documents" || (sp.tab === "hr" && hrView) ? sp.tab : sp.tab === "organizations" || sp.q || sp.kind || sp.archived || sp.new ? "organizations" : "tableau";
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const archived = sp.archived === "1";
  const kind = (ORG_KINDS as readonly string[]).includes(sp.kind ?? "") ? sp.kind! : null;
  const t = await getTranslations();
  const canEdit = can(user.role, "resources.edit");
  const offset = (page - 1) * PAGE_SIZE;
  // Trois rubriques : Annuaire (clients → projets → sites, organisations, contacts, sites), Équipes (RH), Documents (pièces de tous les projets visibles)
  const annuaire: Tab[] = ["clients", "organizations", "contacts", "sites"];
  const group = tab === "tableau" ? "tableau" : annuaire.includes(tab) ? "annuaire" : tab === "hr" ? "equipes" : "documents";
  const tabNav = (
    <ViewTabs label={t("resources.title")} current={group}
      tabs={[
        { key: "tableau", label: t("resourcesDash.tab"), href: "/resources?tab=tableau" },
        { key: "annuaire", label: t("resources.groups.annuaire"), href: "/resources?tab=clients" },
        ...(hrView ? [{ key: "equipes", label: t("resources.groups.equipes"), href: "/resources?tab=hr" }] : []),
        { key: "documents", label: t("resources.groups.documents"), href: "/resources?tab=documents" },
      ]}
      sub={group === "annuaire" ? { current: tab, tabs: annuaire.map((k) => ({ key: k, label: t(`resources.${k}`), href: `/resources?tab=${k}` })) } : undefined} />
  );

  if (tab === "tableau") {
    return (
      <>
        <PageHeader title={t("resources.title")} actions={<DataMenu canImport={false} canDeposit={can(user.role, "inbox.use")} />} />
        {tabNav}
        <ResourcesDashboard hrView={hrView} />
      </>
    );
  }

  if (tab === "documents") {
    const fmt = await getFormatter();
    const like = sp.q?.trim() ? `%${sp.q.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
    const docs = await dbAsCurrentUser((tx) => tx`
      SELECT * FROM (
        SELECT 'piece' AS kind, a.document_id::text AS id, a.filename AS title, coalesce(i.subject, i.sender) AS detail, i.received_at AS at, p.id AS project_id, p.code
          FROM inbox_attachments a JOIN inbox_items i ON i.id = a.inbox_item_id JOIN projects p ON p.id = i.project_id
          WHERE i.status = 'rattache' AND a.document_id IS NOT NULL
        UNION ALL
        SELECT 'pv', r.document_id::text, iv.code || ' · PV ' || r.report_no, iv.title, r.created_at, p.id, p.code
          FROM intervention_reports r JOIN interventions iv ON iv.id = r.intervention_id JOIN projects p ON p.id = iv.project_id
        UNION ALL
        SELECT 'lien', l.url, l.title, l.provider, l.created_at, p.id, p.code
          FROM external_links l JOIN projects p ON p.id = l.project_id
      ) d WHERE ${like ? tx`(d.title ILIKE ${like} OR d.detail ILIKE ${like} OR d.code ILIKE ${like})` : tx`true`}
      ORDER BY d.at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${offset}`);
    const list = docs.slice(0, PAGE_SIZE);
    return (
      <>
        <PageHeader title={t("resources.title")} description={t("resources.documentsHint")}
          actions={<DataMenu canImport={false} canDeposit={can(user.role, "inbox.use")} />} />
        {tabNav}
        {!sp.q && page === 1 && <DocumentsDashboard inbox={can(user.role, "inbox.use")} />}
        <FilterBar action="/resources" q={sp.q} persistKey="resources-documents" hidden={{ tab: "documents" }} />
        {list.length === 0 ? <EmptyState title={t("resources.documentsEmpty")} /> : (
          <DataTable rows={list} rowKey={(r) => `${r.kind}-${r.id}`} columns={[
            { key: "title", header: t("fields.title"), render: (r) => (
              <a href={r.kind === "lien" ? String(r.id) : `/documents/${r.id}`} {...(r.kind === "lien" ? { target: "_blank", rel: "noopener noreferrer" } : {})} className="font-medium text-accent hover:underline">
                {String(r.title)}<span className="block text-xs font-normal text-muted">{String(r.detail ?? "")}</span></a>) },
            { key: "kind", header: t("fields.kind"), render: (r) => <Badge tone={r.kind === "pv" ? "info" : "neutral"}>{t(`resources.docKind.${r.kind}`)}</Badge> },
            { key: "prj", header: t("fields.project_id"), render: (r) => <Link href={`/projects/${r.project_id}?tab=documents`} className="font-mono text-xs text-accent hover:underline">{String(r.code)}</Link> },
            { key: "at", header: t("common.date"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => fmt.dateTime(new Date(String(r.at)), { dateStyle: "medium" }) },
          ]} />
        )}
        <Pagination page={page} hasMore={docs.length > PAGE_SIZE} basePath="/resources" params={{ tab: "documents", q: sp.q }} />
      </>
    );
  }

  if (tab === "clients") {
    const data = await dbAsCurrentUser(async (tx) => {
      const options = await loadOptions(tx, ["organizations"]);
      const { clients, orphanSites } = await loadClients(tx, { q: sp.q, archived });
      const allSites = await tx<{ value: string; label: string; org: string | null }[]>`SELECT s.id AS value, s.name AS label, s.organization_id AS org
        FROM sites s WHERE s.archived_at IS NULL ORDER BY s.name LIMIT 2000`;
      return { options, clients, orphanSites, allSites: allSites.map((r) => ({ value: r.value, label: r.label, org: r.org })) };
    });
    return (
      <>
        <PageHeader title={t("resources.title")} actions={<div className="flex flex-wrap items-center gap-2">
          {canEdit && <CreateRecordButton kind="site" title={t("resources.newSite")} label={t("resources.newSite")} variant="outline" options={data.options} />}
          {canEdit && <CreateRecordButton kind="organization" title={t("resources.newOrganization")} label={t("resources.newOrganization")} options={data.options} />}
        </div>} />
        {tabNav}
        <FilterBar action="/resources" q={sp.q} hidden={{ tab }} persistKey="resources.clients"
          selects={[{ name: "archived", label: t("common.archived"), value: archived ? "1" : "", options: [{ value: "1", label: t("common.yes") }] }]} />
        <ClientsTab clients={data.clients} orphanSites={archived ? [] : data.orphanSites} allSites={data.allSites} options={data.options}
          canEdit={canEdit} canLinkSites={can(user.role, "biomedical.validate")} />
      </>
    );
  }

  if (tab === "hr") {
    const now = (await serverToday()).slice(0, 7);
    const month = monthParam(sp.month, `${now}-01`);
    const from = monthParam(sp.from, `${now.slice(0, 4)}-01-01`);
    const to = monthParam(sp.to, `${now.slice(0, 4)}-12-01`);
    const costs = can(user.role, "hr.costs");
    const hr = await dbAsCurrentUser((tx) => loadHrTab(tx, { archived, q: sp.q?.trim() || null, month, from, to, costs }));
    return (
      <>
        <PageHeader title={t("resources.title")} description={t("hr.description")} />
        {tabNav}
        <HrTab data={hr} month={month} from={from} to={to} costs={costs} archived={archived} q={sp.q} />
      </>
    );
  }

  const data = await dbAsCurrentUser(async (tx) => {
    const options = await loadOptions(tx, ["organizations"]);
    const arch = archived ? tx`archived_at IS NOT NULL` : tx`archived_at IS NULL`;
    const search = tsq ? tx`search @@ to_tsquery('simple', ${tsq})` : tx`true`;
    if (tab === "organizations") {
      const rows = await tx`SELECT o.*, (SELECT count(*)::int FROM contacts c WHERE c.organization_id = o.id AND c.archived_at IS NULL) AS contact_count
        FROM organizations o WHERE ${arch} AND ${search} AND ${kind ? tx`${kind} = ANY(kinds)` : tx`true`}
        ORDER BY name LIMIT ${PAGE_SIZE + 1} OFFSET ${offset}`;
      return { rows, options, locations: [] as Record<string, unknown>[] };
    }
    if (tab === "contacts") {
      const rows = await tx`SELECT c.*, o.name AS organization_name FROM contacts c LEFT JOIN organizations o ON o.id = c.organization_id
        WHERE ${archived ? tx`c.archived_at IS NOT NULL` : tx`c.archived_at IS NULL`} AND ${tsq ? tx`c.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
        ORDER BY c.last_name, c.first_name LIMIT ${PAGE_SIZE + 1} OFFSET ${offset}`;
      return { rows, options, locations: [] as Record<string, unknown>[] };
    }
    const rows = await tx`SELECT s.*, o.name AS organization_name FROM sites s LEFT JOIN organizations o ON o.id = s.organization_id
      WHERE ${archived ? tx`s.archived_at IS NOT NULL` : tx`s.archived_at IS NULL`} AND ${tsq ? tx`s.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
      ORDER BY s.name LIMIT ${PAGE_SIZE + 1} OFFSET ${offset}`;
    const ids = rows.slice(0, PAGE_SIZE).map((r) => r.id as string);
    const locations = ids.length ? await tx`SELECT * FROM locations WHERE site_id = ANY(${ids}) AND archived_at IS NULL ORDER BY kind, name` : [];
    return { rows, options, locations };
  });

  const rows = data.rows.slice(0, PAGE_SIZE) as Record<string, unknown>[];
  const hasMore = data.rows.length > PAGE_SIZE;
  const createKind = tab === "organizations" ? "organization" : tab === "contacts" ? "contact" : "site";
  const createLabel = t(tab === "organizations" ? "resources.newOrganization" : tab === "contacts" ? "resources.newContact" : "resources.newSite");
  const archiveCol = canEdit ? [{ key: "arch", header: "", className: "text-right", render: (r: Record<string, unknown>) => <ArchiveToggle kind={createKind} id={String(r.id)} archived={!!r.archived_at} /> }] : [];

  return (
    <>
      <PageHeader title={t("resources.title")} actions={<div className="flex flex-wrap items-center gap-2">
        <DataMenu kind={createKind} {...dataAccess(user.role, createKind)} />
        {canEdit && <CreateRecordButton kind={createKind} title={createLabel} label={createLabel} options={data.options} defaultOpen={sp.new === "1"} />}
      </div>} />
      {tabNav}
      <FilterBar action="/resources" q={sp.q} hidden={{ tab }} persistKey={`resources.${tab}`}
        selects={[
          ...(tab === "organizations" ? [{ name: "kind", label: t("fields.kinds"), value: kind ?? "", options: ORG_KINDS.map((k) => ({ value: k, label: t(`enums.orgKind.${k}`) })) }] : []),
          { name: "archived", label: t("common.archived"), value: archived ? "1" : "", options: [{ value: "1", label: t("common.yes") }] },
        ]} />
      {rows.length === 0 ? (
        <EmptyState title={sp.q || kind || archived ? t("resources.emptyFiltered") : t(tab === "organizations" ? "resources.emptyOrganizations" : tab === "contacts" ? "resources.emptyContacts" : "resources.emptySites")} />
      ) : tab === "organizations" ? (
        <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
          { key: "name", header: t("fields.name"), render: (r) => <OrgLink id={r.id} name={r.name} className="font-medium text-accent hover:underline" /> },
          { key: "kinds", header: t("fields.kinds"), render: (r) => <span className="flex flex-wrap gap-1">{(r.kinds as string[]).map((k) => <Badge key={k}>{t(`enums.orgKind.${k}`)}</Badge>)}</span> },
          { key: "loc", header: t("fields.city"), hideOnMobile: true, render: (r) => [r.city, r.country].filter(Boolean).join(", ") },
          { key: "contacts", header: t("resources.linkedContacts"), hideOnMobile: true, render: (r) => <Link className="text-accent hover:underline" href={`/resources?tab=contacts&q=${encodeURIComponent(String(r.name))}`}>{String(r.contact_count)}</Link> },
          ...archiveCol,
        ]} />
      ) : tab === "contacts" ? (
        <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
          { key: "name", header: t("fields.name"), render: (r) => {
            const label = [r.first_name, r.last_name].filter(Boolean).join(" ");
            return canEdit ? <EditRecordTrigger kind="contact" title={label} initial={r} options={data.options}>{label}</EditRecordTrigger> : <span className="font-medium">{label}</span>;
          } },
          { key: "org", header: t("fields.organization_id"), render: (r) => r.organization_name ? <OrgLink id={r.organization_id} name={r.organization_name} /> : "—" },
          { key: "job", header: t("fields.job_title"), hideOnMobile: true, render: (r) => (r.job_title as string) ?? "" },
          { key: "email", header: t("fields.email"), hideOnMobile: true, render: (r) => r.email ? <a className="text-accent hover:underline" href={`mailto:${r.email}`}>{String(r.email)}</a> : "" },
          { key: "phone", header: t("fields.phone"), hideOnMobile: true, render: (r) => r.phone ? <a href={`tel:${r.phone}`}>{String(r.phone)}</a> : "" },
          ...archiveCol,
        ]} />
      ) : (
        <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
          { key: "name", header: t("fields.name"), render: (r) => canEdit
            ? <EditRecordTrigger kind="site" title={String(r.name)} initial={r} options={data.options}
                extra={<LocationsPanel siteId={String(r.id)} locations={data.locations.filter((l) => l.site_id === r.id)} />}>{String(r.name)}</EditRecordTrigger>
            : <span className="font-medium">{String(r.name)}</span> },
          { key: "org", header: t("fields.organization_id"), render: (r) => r.organization_name ? <OrgLink id={r.organization_id} name={r.organization_name} /> : "—" },
          { key: "loc", header: t("fields.city"), hideOnMobile: true, render: (r) => [r.city, r.country].filter(Boolean).join(", ") },
          { key: "locs", header: t("resources.locations"), hideOnMobile: true, render: (r) => String(data.locations.filter((l) => l.site_id === r.id).length) },
          ...archiveCol,
        ]} />
      )}
      <Pagination page={page} hasMore={hasMore} basePath="/resources" params={{ tab, q: sp.q, kind: kind ?? undefined, archived: archived ? "1" : undefined }} />
    </>
  );
}
