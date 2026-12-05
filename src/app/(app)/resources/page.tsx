import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { ArchiveToggle } from "@/components/records/archive-toggle";
import { Badge, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { ORG_KINDS } from "@/lib/domain/enums";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";
import { cn } from "@/lib/utils";
import { LocationsPanel } from "./locations-panel";
import { HrTab, loadHrTab } from "./hr-tab";

export const metadata = { title: "Ressources" };
type Tab = "organizations" | "contacts" | "sites" | "hr";
type SP = { tab?: string; q?: string; kind?: string; archived?: string; page?: string; new?: string; month?: string; from?: string; to?: string };
const monthParam = (v: string | undefined, fallback: string) => (v && /^\d{4}-\d{2}/.test(v) ? `${v.slice(0, 7)}-01` : fallback);

export default async function ResourcesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("resources.view");
  const sp = await searchParams;
  const hrView = can(user.role, "hr.view");
  const tab: Tab = sp.tab === "contacts" || sp.tab === "sites" || (sp.tab === "hr" && hrView) ? sp.tab : "organizations";
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const archived = sp.archived === "1";
  const kind = (ORG_KINDS as readonly string[]).includes(sp.kind ?? "") ? sp.kind! : null;
  const t = await getTranslations();
  const canEdit = can(user.role, "resources.edit");
  const offset = (page - 1) * PAGE_SIZE;
  const tabs: { key: Tab; label: string }[] = [
    { key: "organizations", label: t("resources.organizations") },
    { key: "contacts", label: t("resources.contacts") },
    { key: "sites", label: t("resources.sites") },
    ...(hrView ? [{ key: "hr" as const, label: t("hr.title") }] : []),
  ];
  const tabNav = (
    <nav className="mb-4 flex gap-1 border-b border-border" aria-label={t("resources.title")}>
      {tabs.map((x) => (
        <Link key={x.key} href={`/resources?tab=${x.key}`} aria-current={tab === x.key ? "page" : undefined}
          className={cn("border-b-2 px-3 py-2 text-sm", tab === x.key ? "border-accent font-medium" : "border-transparent hover:border-border")}>{x.label}</Link>
      ))}
    </nav>
  );

  if (tab === "hr") {
    const now = new Date().toISOString().slice(0, 7);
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
      <PageHeader title={t("resources.title")} actions={canEdit && <CreateRecordButton kind={createKind} title={createLabel} label={createLabel} options={data.options} defaultOpen={sp.new === "1"} />} />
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
          { key: "name", header: t("fields.name"), render: (r) => canEdit
            ? <EditRecordTrigger kind="organization" title={String(r.name)} initial={r}>{String(r.name)}</EditRecordTrigger>
            : <span className="font-medium">{String(r.name)}</span> },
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
          { key: "org", header: t("fields.organization_id"), render: (r) => (r.organization_name as string) ?? "—" },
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
          { key: "org", header: t("fields.organization_id"), render: (r) => (r.organization_name as string) ?? "—" },
          { key: "loc", header: t("fields.city"), hideOnMobile: true, render: (r) => [r.city, r.country].filter(Boolean).join(", ") },
          { key: "locs", header: t("resources.locations"), hideOnMobile: true, render: (r) => String(data.locations.filter((l) => l.site_id === r.id).length) },
          ...archiveCol,
        ]} />
      )}
      <Pagination page={page} hasMore={hasMore} basePath="/resources" params={{ tab, q: sp.q, kind: kind ?? undefined, archived: archived ? "1" : undefined }} />
    </>
  );
}
