import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { Badge, PageHeader } from "@/components/ui/feedback";
import { Panel } from "@/components/today/dashboard";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { loadOptions } from "@/lib/queries/options";
import { loadOrganization, type OrgScope } from "@/lib/queries/organizations";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";
import { OrgDashboard } from "./org-dashboard";

type R = Record<string, unknown>;

export const generateMetadata = titled("organization");

/**
 * Fiche organisation 360° (spec §4.2, 2026-12-10) : identité, tableau de bord, contacts, sites, opportunités, appels d'offres,
 * projets et contrats, factures (finance), commandes et devis (achats), parc biomédical, intervenants externes (RH).
 * Lecture pour tous les rôles qui voient les ressources ; chaque rubrique suit la capacité du rôle et la RLS.
 */
export default async function OrganizationPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("resources.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const canEdit = can(user.role, "resources.edit");
  const scope: OrgScope = {
    business: can(user.role, "business.view"), projects: can(user.role, "projects.view"), finance: can(user.role, "finance.view"),
    purchases: can(user.role, "purchases.view"), biomedical: can(user.role, "biomedical.view"), hr: can(user.role, "hr.view"),
  };
  const data = await dbAsCurrentUser(async (tx) => {
    const r = await loadOrganization(tx, id, scope);
    return r ? { ...r, options: canEdit ? await loadOptions(tx, ["organizations"]) : {} } : null;
  });
  if (!data) notFound();
  const { org } = data;
  const today = await serverToday();
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(`${String(v).slice(0, 10)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) : "—");
  const money = (v: unknown, ccy: unknown) => (v == null || !ccy ? "—" : fmt.number(Number(v), { style: "currency", currency: String(ccy) }));
  const name = String(org.name);
  const kinds = (org.kinds as string[] | null) ?? [];
  const contactName = (c: R) => [c.first_name, c.last_name].filter(Boolean).join(" ");
  const archivedBadge = (r: R) => (r.archived_at ? <> <Badge>{t("common.archived")}</Badge></> : null);

  return (
    <>
      <Breadcrumbs items={[{ label: t("resources.title"), href: "/resources?tab=tableau" }, { label: t("resources.organizations"), href: "/resources?tab=organizations" }, { label: name }]} />
      <PageHeader title={name}
        description={<span className="inline-flex flex-wrap items-center gap-2">
          {org.archived_at ? <Badge tone="neutral">{t("common.archived")}</Badge> : null}
          {kinds.map((k) => <Badge key={k}>{t(`enums.orgKind.${k}`)}</Badge>)}
          <span>{[org.city, org.country].filter(Boolean).join(", ")}</span>
        </span>}
        actions={canEdit ? <EditRecordTrigger kind="organization" title={name} initial={org}
          className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger> : null} />

      <p id="org-entete" className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
        {org.email ? <span>{t("fields.email")} : <a className="text-accent hover:underline" href={`mailto:${String(org.email)}`}>{String(org.email)}</a></span> : null}
        {org.phone ? <span>{t("fields.phone")} : <a className="text-fg" href={`tel:${String(org.phone)}`}>{String(org.phone)}</a></span> : null}
        {org.website ? <span>{t("fields.website")} : <a className="text-accent hover:underline" href={String(org.website)} target="_blank" rel="noreferrer noopener">{String(org.website).replace(/^https?:\/\//, "")}</a></span> : null}
        {org.tax_id ? <span>{t("fields.tax_id")} : <span className="text-fg">{String(org.tax_id)}</span></span> : null}
        {org.address ? <span>{t("fields.address")} : <span className="text-fg">{String(org.address)}</span></span> : null}
        {data.inboxCount > 0 && can(user.role, "inbox.use") ? <span>{t("org.inbox", { n: data.inboxCount })}</span> : null}
      </p>

      <OrgDashboard org={org} scope={scope} today={today} canEdit={canEdit} data={data} />

      {((org.tags as string[] | null) ?? []).length > 0 || org.notes ? (
        <Panel id="org-notes" title={t("fields.notes")} className="mb-4">
          {((org.tags as string[] | null) ?? []).length > 0 && <p className="mb-2 flex flex-wrap gap-1">{(org.tags as string[]).map((g) => <Badge key={g}>{g}</Badge>)}</p>}
          {org.notes ? <p className="whitespace-pre-wrap text-sm">{String(org.notes)}</p> : null}
        </Panel>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel id="org-contacts" title={`${t("resources.contacts")} (${data.contacts.length})`}
          link={canEdit ? undefined : { href: `/resources?tab=contacts&q=${encodeURIComponent(name)}`, label: t("org.seeList") }}>
          {canEdit && <div className="mb-3"><CreateRecordButton kind="contact" title={t("resources.newContact")} label={t("resources.newContact")}
            options={data.options} defaults={{ organization_id: id }} /></div>}
          {data.contacts.length === 0 ? <p className="text-sm text-muted">{t("org.noContacts")}</p> : (
            <ul className="divide-y divide-border text-sm">
              {data.contacts.map((c) => (
                <li key={String(c.id)} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                  <span className="min-w-0">
                    {canEdit ? <EditRecordTrigger kind="contact" title={contactName(c)} initial={{ ...c, organization_id: id }} options={data.options}>{contactName(c)}</EditRecordTrigger>
                      : <span className="font-medium">{contactName(c)}</span>}
                    {c.job_title ? <span className="text-muted"> · {String(c.job_title)}</span> : null}{archivedBadge(c)}
                  </span>
                  <span className="flex flex-wrap gap-x-3 text-muted">
                    {c.email ? <a className="text-accent hover:underline" href={`mailto:${String(c.email)}`}>{String(c.email)}</a> : null}
                    {c.phone ? <a href={`tel:${String(c.phone)}`}>{String(c.phone)}</a> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel id="org-sites" title={`${t("resources.sites")} (${data.sites.length})`} link={{ href: `/resources?tab=sites&q=${encodeURIComponent(name)}`, label: t("org.seeList") }}>
          {data.sites.length === 0 ? <p className="text-sm text-muted">{t("org.noSites")}</p> : (
            <ul className="divide-y divide-border text-sm">
              {data.sites.map((s) => (
                <li key={String(s.id)} className="flex justify-between gap-3 py-2">
                  <span><span className="font-medium">{String(s.name)}</span>{s.city ? <span className="text-muted"> · {String(s.city)}</span> : null}{archivedBadge(s)}</span>
                  {scope.biomedical && <span className="shrink-0 text-muted">{t("org.equipmentCount", { n: Number(s.equipment_count) })}</span>}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {scope.business && data.opportunities.length > 0 && (
        <Panel id="org-opportunites" title={`${t("org.opportunities")} (${data.opportunities.length})`} className="mt-4">
          <DataTable rows={data.opportunities} rowKey={(r) => String(r.id)} columns={[
            { key: "title", header: t("fields.title"), render: (r) => <Link className="font-medium text-accent hover:underline" href={`/business/opportunities/${String(r.id)}`}>{String(r.title)}</Link> },
            { key: "stage", header: t("fields.stage"), render: (r) => <StatusBadge kind="opportunityStage" value={String(r.stage)} /> },
            { key: "amount", header: t("fields.estimated_amount"), className: "text-right tabular-nums", hideOnMobile: true, render: (r) => money(r.estimated_amount, r.currency) },
            { key: "deadline", header: t("fields.deadline"), hideOnMobile: true, render: (r) => d(r.deadline) },
            { key: "owner", header: t("fields.owner_id"), hideOnMobile: true, render: (r) => String(r.owner ?? "—") },
          ]} />
        </Panel>
      )}

      {scope.business && data.tenders.length > 0 && (
        <Panel id="org-ao" title={`${t("org.tenders")} (${data.tenders.length})`} className="mt-4"
          link={{ href: "/business?view=prospects", label: t("org.seeList") }}>
          <ul className="divide-y divide-border text-sm">
            {data.tenders.map((r) => (
              <li key={String(r.id)} className="flex flex-wrap justify-between gap-3 py-2">
                <span><span className="font-mono text-xs text-muted">{String(r.reference ?? "")}</span> <span className="font-medium">{String(r.title)}</span></span>
                <span className="flex items-center gap-2 text-muted">{d(r.deadline)} <StatusBadge kind="tenderStatus" value={String(r.status)} /></span>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {scope.projects && data.projects.length > 0 && (
        <Panel id="org-projets" title={`${t("projects.title")} (${data.projects.length})`} className="mt-4">
          <DataTable rows={data.projects} rowKey={(r) => String(r.id)} columns={[
            { key: "code", header: t("fields.code"), render: (r) => <Link className="font-mono text-accent hover:underline" href={`/projects/${String(r.id)}`}>{String(r.code)}</Link> },
            { key: "title", header: t("fields.title"), render: (r) => String(r.title) },
            { key: "status", header: t("fields.status"), render: (r) => <StatusBadge kind="projectStatus" value={String(r.status)} /> },
            { key: "dates", header: t("org.period"), hideOnMobile: true, render: (r) => `${d(r.start_date)} → ${d(r.end_date)}` },
          ]} />
        </Panel>
      )}

      {scope.projects && data.contracts.length > 0 && (
        <Panel id="org-contrats" title={`${t("org.contracts")} (${data.contracts.length})`} className="mt-4">
          <DataTable rows={data.contracts} rowKey={(r) => String(r.id)} columns={[
            { key: "ref", header: t("fields.reference"), render: (r) => <Link className="text-accent hover:underline" href={`/projects/${String(r.project_id)}?tab=finances#contrats`}>{String(r.reference ?? r.title ?? "—")}</Link> },
            { key: "title", header: t("fields.title"), hideOnMobile: true, render: (r) => String(r.title ?? "") },
            { key: "project", header: t("fields.project_id"), render: (r) => <span className="font-mono text-xs">{String(r.project_code)}</span> },
            { key: "signed", header: t("fields.signed_on"), hideOnMobile: true, render: (r) => d(r.signed_on) },
            { key: "amount", header: t("fields.amount_ht"), className: "text-right tabular-nums", render: (r) => money(r.amount_ht, r.currency) },
          ]} />
        </Panel>
      )}

      {scope.finance && data.invoices.length > 0 && (
        <Panel id="org-factures" title={`${t("org.invoices")} (${data.invoices.length})`} className="mt-4">
          <DataTable rows={data.invoices} rowKey={(r) => String(r.id)} columns={[
            { key: "number", header: t("fields.number"), render: (r) => <Link className="font-mono text-accent hover:underline" href={`/finance/invoices/${String(r.id)}`}>{String(r.number ?? "—")}</Link> },
            { key: "dir", header: t("fields.direction"), render: (r) => t(r.direction === "client" ? "org.dirClient" : "org.dirSupplier") },
            { key: "issue", header: t("fields.issue_date"), hideOnMobile: true, render: (r) => d(r.issue_date) },
            { key: "due", header: t("fields.due_date"), render: (r) => <span className={r.due_date && String(r.due_date) < today && Number(r.open) > 0 ? "font-semibold text-danger" : ""}>{d(r.due_date)}</span> },
            { key: "ttc", header: t("fields.amount_ttc"), className: "text-right tabular-nums", hideOnMobile: true, render: (r) => money(r.amount_ttc, r.currency) },
            { key: "open", header: t("org.open"), className: "text-right tabular-nums", render: (r) => Number(r.open) > 0 ? money(r.open, r.currency) : <Badge tone="ok">{t("org.settled")}</Badge> },
          ]} />
        </Panel>
      )}

      {scope.purchases && data.orders.length > 0 && (
        <Panel id="org-commandes" title={`${t("org.orders")} (${data.orders.length})`} className="mt-4">
          <DataTable rows={data.orders} rowKey={(r) => String(r.id)} columns={[
            { key: "ref", header: t("fields.reference"), render: (r) => <Link className="font-mono text-accent hover:underline" href={`/purchases/orders/${String(r.id)}`}>{String(r.reference ?? "—")}</Link> },
            { key: "project", header: t("fields.project_id"), render: (r) => <span className="font-mono text-xs">{String(r.project_code)}</span> },
            { key: "status", header: t("fields.status"), render: (r) => <StatusBadge kind="poStatus" value={String(r.status)} /> },
            { key: "date", header: t("fields.ordered_on"), hideOnMobile: true, render: (r) => d(r.ordered_on) },
            { key: "amount", header: t("fields.amount_ht"), className: "text-right tabular-nums", render: (r) => money(r.amount_ht, r.currency) },
          ]} />
        </Panel>
      )}

      {scope.business && data.quotes.length > 0 && (
        <Panel id="org-devis" title={`${t("org.quotes")} (${data.quotes.length})`} className="mt-4">
          <ul className="divide-y divide-border text-sm">
            {data.quotes.map((q) => (
              <li key={String(q.id)} className="flex flex-wrap justify-between gap-3 py-2">
                <span>{q.opportunity_id
                  ? <Link className="text-accent hover:underline" href={`/business/opportunities/${String(q.opportunity_id)}?tab=consultation`}>{String(q.quote_ref ?? "—")}</Link>
                  : String(q.quote_ref ?? "—")}{q.opportunity_title ? <span className="text-muted"> · {String(q.opportunity_title)}</span> : null}</span>
                <span className="flex items-center gap-2 text-muted">{d(q.quote_date)} <StatusBadge kind="quoteStatus" value={String(q.status)} /></span>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {scope.biomedical && data.equipment.length > 0 && (
        <Panel id="org-parc" title={`${t("org.equipment")} (${data.equipment.length > 100 ? "100+" : data.equipment.length})`} className="mt-4">
          <DataTable rows={data.equipment.slice(0, 100)} rowKey={(r) => String(r.id)} columns={[
            { key: "code", header: t("fields.code"), render: (r) => <Link className="font-mono text-accent hover:underline" href={`/biomedical/equipment/${String(r.id)}`}>{String(r.code)}</Link> },
            { key: "designation", header: t("fields.designation"), render: (r) => String(r.designation) },
            { key: "status", header: t("fields.status"), render: (r) => <StatusBadge kind="equipmentStatus" value={String(r.status)} /> },
            { key: "crit", header: t("fields.criticality"), hideOnMobile: true, render: (r) => <StatusBadge kind="criticality" value={String(r.criticality)} /> },
          ]} />
        </Panel>
      )}

      {scope.biomedical && data.interventions.length > 0 && (() => {
        const inst = data.interventions.filter((r) => ((r.types as string[]) ?? []).some((k) => k === "installation" || k === "mes"));
        const table = (rows: R[]) => <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
          { key: "code", header: t("fields.code"), render: (r) => <Link className="font-mono text-accent hover:underline" href={`/biomedical/interventions/${String(r.id)}`}>{String(r.code)}</Link> },
          { key: "title", header: t("fields.title"), render: (r) => <>{String(r.title)}<span className="block text-xs text-muted">{((r.types as string[]) ?? []).map((k) => t(`enums.interventionType.${k}`)).join(" · ")} · {String(r.project_code)}</span></> },
          { key: "d", header: t("fields.started_on"), hideOnMobile: true, render: (r) => d(r.started_on) },
          { key: "st", header: t("fields.status"), render: (r) => <StatusBadge kind="interventionStatus" value={String(r.status)} /> },
        ]} />;
        return <>
          {inst.length > 0 && <Panel id="org-installations" title={`${t("org.installations")} (${inst.length})`} className="mt-4">{table(inst)}</Panel>}
          <Panel id="org-interventions" title={`${t("org.interventions")} (${data.interventions.length >= 50 ? "50+" : data.interventions.length})`} className="mt-4">{table(data.interventions)}</Panel>
        </>;
      })()}

      {scope.biomedical && data.warranties.length > 0 && (
        <Panel id="org-garanties" title={`${t("org.warranties")} (${data.warranties.length})`} className="mt-4">
          <ul className="divide-y divide-border text-sm">
            {data.warranties.map((w) => {
              const end = String(w.warranty_end);
              const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
              return (
                <li key={String(w.id)} className="flex flex-wrap items-center gap-2 py-1.5">
                  <Link className="font-mono text-accent hover:underline" href={`/biomedical/equipment/${String(w.id)}`}>{String(w.code)}</Link>
                  <span className="min-w-0 truncate">{String(w.designation)}{w.owned ? null : <span className="text-xs text-muted"> · {t("org.byMaker")}</span>}</span>
                  <span className={`ml-auto shrink-0 text-xs font-semibold ${days < 0 ? "text-muted" : days <= 90 ? "text-warn" : "text-ok"}`}>
                    {days < 0 ? t("org.warrantyEnded", { date: d(end) }) : t("org.warrantyUntil", { date: d(end), n: days })}</span>
                </li>
              );
            })}
          </ul>
        </Panel>
      )}

      {data.exchanges.length > 0 && (
        <Panel id="org-echanges" title={`${t("org.exchanges")} (${data.exchanges.length >= 30 ? "30+" : data.exchanges.length})`} className="mt-4">
          <ul className="divide-y divide-border text-sm">
            {data.exchanges.map((x) => (
              <li key={`${x.src}-${x.id}`} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="w-24 shrink-0 text-xs text-muted">{d(x.day)}</span>
                <Badge>{x.src === "inbox" ? t("nav.inbox") : t(`enums.activityKind.${x.kind}`)}</Badge>
                <Link className="min-w-0 truncate text-fg hover:underline" href={x.src === "inbox" ? `/inbox/${String(x.id)}` : `/projects/${String(x.project_id)}?tab=journal`}>{String(x.title) || "—"}</Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {scope.hr && data.people.length > 0 && (
        <Panel id="org-intervenants" title={`${t("org.people")} (${data.people.length})`} className="mt-4">
          <ul className="divide-y divide-border text-sm">
            {data.people.map((p) => (
              <li key={String(p.id)} className="py-2"><Link className="font-medium text-accent hover:underline" href={`/resources/hr/${String(p.id)}`}>{String(p.full_name)}</Link>
                {p.job_title ? <span className="text-muted"> · {String(p.job_title)}</span> : null}</li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}
