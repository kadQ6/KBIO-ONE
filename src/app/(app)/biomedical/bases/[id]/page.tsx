import Link from "next/link";
import { OrgLink } from "@/components/ui/org-link";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ViewTabs } from "@/components/ui/view-tabs";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { AddEquipmentByCode, BioDelete, EquipmentImport } from "@/components/biomedical/bio-client";
import { GmaoDelete, ModelDocUpload, ProjectSiteLink, ProjectSiteUnlink, StockTransfer, WorkOrderActions, WorkshopActions } from "@/components/gmao/gmao-client";
import { DataTable } from "@/components/list/data-table";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess, type IoKind } from "@/lib/data-io/engine";
import { FilterBar } from "@/components/list/filter-bar";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { CRITICALITIES, EQUIPMENT_STATUSES } from "@/lib/domain/biomedical";
import { COST_CATEGORIES, WO_PRIORITIES, WO_STATUSES, isLate, toolValidity, type WoLite, type WoStatus, type WorkshopStatus } from "@/lib/domain/gmao";
import { loadBaseFocus, loadBaseHeader, loadBaseSites, loadBudget, loadExtraIndicators, loadKpis, loadModelDocs, loadParc, loadPlanning, loadReferentials, loadStock, loadWorkOrders, loadWorkshop } from "@/lib/queries/gmao";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";
import { cn, isoDay } from "@/lib/utils";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";
import { BaseDashboard } from "./base-dashboard";

/** ECME dont l'étalonnage échoit dans ce délai : signalés dans « À faire maintenant ». */
const TOOL_WARN_DAYS = 30;

export const generateMetadata = titled("gmaoBase");
const TABS = ["tableau", "parc", "sites", "planning", "demandes", "interventions", "atelier", "stock", "documents", "referentiels", "budget"] as const;
type Tab = (typeof TABS)[number];
type SP = { tab?: string; year?: string; q?: string; status?: string; crit?: string; site?: string; priority?: string; page?: string; all?: string };
const pick = <T extends string>(v: string | undefined, list: readonly T[]) => ((list as readonly string[]).includes(v ?? "") ? (v as T) : null);
/** Valeur datetime-local (UTC) pour le formulaire. */
const dtLocal = (v: unknown) => (v ? new Date(String(v)).toISOString().slice(0, 16) : "");

export default async function GmaoBasePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const user = await requirePage("biomedical.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const tab: Tab = pick(sp.tab, TABS) ?? "tableau";
  // Barre « Fichiers » limitée à cette base (project_id) ; stock (pièces non rattachées à une base) et autres onglets : dépôt seul
  const ioKind: IoKind | null = tab === "parc" ? "equipment" : tab === "interventions" ? "intervention" : tab === "planning" ? "maintenancePlan" : tab === "referentiels" ? "tool" : null;
  const thisYear = new Date().getUTCFullYear();
  const year = /^\d{4}$/.test(sp.year ?? "") && Math.abs(Number(sp.year) - thisYear) <= 20 ? Number(sp.year) : thisYear;
  const page = pageParam(sp.page);
  const canEdit = can(user.role, "biomedical.edit");
  const canManage = can(user.role, "biomedical.validate");
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const dt = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "short", timeStyle: "short" }) : "—");
  const pctf = (v: number | null) => (v === null ? "—" : fmt.number(v, { style: "percent", maximumFractionDigits: 1 }));
  const hrs = (v: number | null) => (v === null ? "—" : `${fmt.number(v, { maximumFractionDigits: 1 })} h`);
  const now = new Date();
  const todayIso = await serverToday();

  const data = await dbAsCurrentUser(async (tx) => {
    const head = await loadBaseHeader(tx, id);
    if (!head) return null;
    const options = await loadOptions(tx, ["sites", "locations", "organizations", "projects", "equipment", "users", "parts"], { projectId: id });
    const r: Record<string, unknown> = {};
    if (tab === "tableau") r.kpis = await loadKpis(tx, id, year, head.targets);
    if (tab === "tableau" || tab === "budget") r.budget = await loadBudget(tx, id, year, (head.settings?.hourly_rate as string) ?? null);
    if (tab === "tableau") {
      const b = r.budget as Awaited<ReturnType<typeof loadBudget>>;
      r.extra = await loadExtraIndicators(tx, id, year, r.kpis as Awaited<ReturnType<typeof loadKpis>>, Number(b.actual), (head.settings?.hourly_rate as string) ?? null);
      r.focus = await loadBaseFocus(tx, id, todayIso, TOOL_WARN_DAYS);
    }
    if (tab === "documents") r.docs = await loadModelDocs(tx, id);
    if (tab === "parc") {
      const q = sp.q ? toPrefixQuery(sp.q) : null;
      const site = sp.site && /^[0-9a-f-]{36}$/.test(sp.site) ? sp.site : null;
      r.parc = await loadParc(tx, { base: id, q, status: pick(sp.status, EQUIPMENT_STATUSES), crit: pick(sp.crit, CRITICALITIES), site, limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE });
    }
    if (tab === "sites") {
      r.sites = await loadBaseSites(tx, id);
      r.allSites = await loadOptions(tx, ["sites"]);
    }
    if (tab === "planning") r.planning = await loadPlanning(tx, id, year);
    if (tab === "demandes") r.orders = await loadWorkOrders(tx, id, { status: sp.status === "all" ? "all" : pick(sp.status, WO_STATUSES), priority: pick(sp.priority, WO_PRIORITIES), q: sp.q ? toPrefixQuery(sp.q) : null });
    if (tab === "interventions") r.itv = await tx`SELECT i.id, i.code, i.title, i.types, i.status, i.result, i.started_on, i.duration_hours, w.code AS wo_code
        FROM interventions i LEFT JOIN work_orders w ON w.intervention_id = i.id WHERE i.project_id = ${id} AND i.status <> 'annulee' ORDER BY i.started_on DESC LIMIT 300`;
    if (tab === "referentiels") r.ref = await loadReferentials(tx, id);
    if (tab === "stock") r.stock = await loadStock(tx, id, sp.q?.trim().slice(0, 100) || null);
    if (tab === "atelier") r.workshop = await loadWorkshop(tx, id, year, sp.all === "1");
    return { ...head, options, x: r };
  });
  if (!data) notFound();
  const p = data.project;
  const ctx = { project_id: id };
  const currency = String(p.currency);
  const money = (v: unknown) => fmt.number(Number(v), { style: "currency", currency });
  const link = (over: Partial<SP>) => {
    const qs = new URLSearchParams(Object.entries({ tab, year: String(year), ...over }).filter(([, v]) => v !== undefined && v !== "") as [string, string][]);
    return `/biomedical/bases/${id}?${qs}`;
  };
  const yearNav = (
    <span className="inline-flex items-center gap-2 text-sm">
      <Link href={link({ year: String(year - 1) })} className="rounded px-2 hover:bg-surface-2" aria-label={t("gmao.prevYear")}>←</Link>
      <span className="font-medium tabular-nums">{year}</span>
      <Link href={link({ year: String(year + 1) })} className="rounded px-2 hover:bg-surface-2" aria-label={t("gmao.nextYear")}>→</Link>
    </span>
  );
  const settingsInitial = data.settings ?? { project_id: id };

  return (
    <>
      <Breadcrumbs items={[{ label: t("bio.title"), href: "/biomedical" }, { label: t("bio.views.bases"), href: "/biomedical?view=bases" }, { label: String(p.code), mono: true }]} />
      <PageHeader title={`${t("gmao.title")} — ${p.code}`} description={<>{String(p.title)}{p.client_name ? <> · <OrgLink id={p.client_org_id} name={p.client_name} /></> : ""} · <Link href={`/projects/${id}`} className="text-accent underline">{t("gmao.openProject")}</Link></>}
        actions={<div className="flex flex-wrap items-center gap-2">
          {ioKind ? <DataMenu kind={ioKind} projectId={id} {...dataAccess(user.role, ioKind)} /> : <DataMenu canImport={false} canDeposit={can(user.role, "inbox.use")} />}
          {canManage ? <EditRecordTrigger kind="gmaoSettings" title={t("gmao.settings.title")} initial={settingsInitial} context={ctx}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("gmao.settings.title")}</EditRecordTrigger> : null}
        </div>} />
      <ViewTabs label={t("gmao.title")} current={tab}
        tabs={TABS.map((v) => ({ key: v, label: t(`gmao.tabs.${v}`), href: `/biomedical/bases/${id}?tab=${v}&year=${year}` }))} />

      {tab === "tableau" && (() => {
        const k = data.x.kpis as Awaited<ReturnType<typeof loadKpis>>;
        const b = data.x.budget as Awaited<ReturnType<typeof loadBudget>>;
        const target = Number(data.settings?.availability_target ?? 95) / 100;
        const tiles: [string, string, string?, ("ok" | "warn" | "danger")?][] = [
          [t("gmao.kpi.equipment"), String(k.equipmentCount), t("gmao.kpi.tracked", { n: k.inServiceBase })],
          [t("gmao.kpi.down"), String(k.down), undefined, k.down > 0 ? "danger" : "ok"],
          [t("gmao.kpi.availability"), pctf(k.availability), t("gmao.kpi.target", { v: pctf(target) }), k.availability === null ? undefined : k.availability >= target ? "ok" : "danger"],
          [t("gmao.kpi.openOrders"), String(k.openOrders), t("gmao.kpi.late", { n: k.lateOrders }), k.lateOrders > 0 ? "warn" : undefined],
          [t("gmao.kpi.mttr"), hrs(k.mttrHours), t("gmao.kpi.failures", { n: k.failures })],
          [t("gmao.kpi.mtbf"), hrs(k.mtbfHours)],
          [t("gmao.kpi.response"), hrs(k.responseHours), t("gmao.kpi.withinTarget", { v: pctf(k.withinTargetRate) })],
          [t("gmao.kpi.preventive"), pctf(k.preventiveRate), t("gmao.kpi.preventiveDetail", { done: k.preventiveDone, late: k.preventiveLate }), k.preventiveLate > 0 ? "warn" : undefined],
          [t("gmao.kpi.budget"), b.planned.gt(0) ? pctf(Number(b.actual.div(b.planned))) : "—", `${money(b.actual.toString())} / ${money(b.planned.toString())}`, b.planned.gt(0) && b.actual.gt(b.planned) ? "danger" : undefined],
        ];
        const x = data.x.extra as Awaited<ReturnType<typeof loadExtraIndicators>>;
        const e = x.extra;
        const extraTiles: [string, string, string?, ("ok" | "warn" | "danger")?][] = [
          [t("gmao.kpi.failureRate"), e.failureRate === null ? "—" : fmt.number(e.failureRate, { maximumFractionDigits: 2 }), t("gmao.kpi.failureRateUnit")],
          [t("gmao.kpi.preventiveShare"), pctf(e.preventiveShare), t("gmao.kpi.preventiveShareDetail", { p: e.preventiveCount, c: e.correctiveCount, ph: fmt.number(e.preventiveHours, { maximumFractionDigits: 1 }), ch: fmt.number(e.correctiveHours, { maximumFractionDigits: 1 }) })],
          [t("gmao.kpi.backlog"), String(e.backlog), t("gmao.kpi.backlogDetail"), e.backlog > 0 ? "warn" : undefined],
          [t("gmao.kpi.costPerEquipment"), e.costPerEquipment === null ? "—" : money(e.costPerEquipment)],
          [t("gmao.kpi.costToValue"), pctf(e.costToValue), x.otherCurrency > 0 ? `${t("gmao.kpi.valued", { n: x.valuedEquipment, total: k.inServiceBase })} · ${t("gmao.kpi.parcOtherCurrency", { n: x.otherCurrency })}` : t("gmao.kpi.valued", { n: x.valuedEquipment, total: k.inServiceBase })],
        ];
        return (
          <div className="space-y-4">
            <div className="flex items-center justify-end gap-2">{yearNav}</div>
            <BaseDashboard id={id} k={k} budget={b} focus={data.x.focus as Awaited<ReturnType<typeof loadBaseFocus>>} target={target} today={todayIso} year={year} money={money} />
            <h2 className="text-sm font-semibold">{t("gmao.kpi.title")}</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              {tiles.map(([label, value, sub, tone]) => (
                <Card key={label}><dl>
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className={cn("mt-1 text-xl font-semibold tabular-nums", tone === "danger" && "text-danger", tone === "warn" && "text-warn", tone === "ok" && "text-ok")}>{value}</dd>
                  {sub ? <dd className="mt-0.5 text-xs text-muted">{sub}</dd> : null}
                </dl></Card>
              ))}
            </div>
            <h2 className="pt-2 text-sm font-semibold">{t("gmao.kpi.more")}</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              {extraTiles.map(([label, value, sub, tone]) => (
                <Card key={label}><dl>
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className={cn("mt-1 text-xl font-semibold tabular-nums", tone === "danger" && "text-danger", tone === "warn" && "text-warn", tone === "ok" && "text-ok")}>{value}</dd>
                  {sub ? <dd className="mt-0.5 text-xs text-muted">{sub}</dd> : null}
                </dl></Card>
              ))}
            </div>
            <section>
              <h2 className="mb-2 text-sm font-semibold">{t("gmao.kpi.ranking")}</h2>
              {x.ranking.length === 0 ? <p className="text-sm text-muted">{t("gmao.kpi.noRanking")}</p> : (
                <DataTable rows={x.ranking} rowKey={(r) => r.id} columns={[
                  { key: "e", header: t("fields.equipment_id"), render: (r) => <Link href={`/biomedical/equipment/${r.id}`} className="hover:underline"><span className="font-mono text-xs text-muted">{r.code}</span> {r.designation}</Link> },
                  { key: "c", header: t("gmao.kpi.cost"), className: "text-right whitespace-nowrap", render: (r) => money(r.cost) },
                  { key: "v", header: t("gmao.kpi.costRatio"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: (r) => (r.acquisition_value ? pctf(r.cost / r.acquisition_value) : "—") },
                  { key: "f", header: t("gmao.kpi.failuresCol"), className: "text-right", render: (r) => String(r.failures) },
                  { key: "d", header: t("gmao.kpi.downtime"), className: "text-right whitespace-nowrap", render: (r) => hrs(r.downtime) },
                ]} />
              )}
              {x.unallocated > 0 && <p className="mt-1 text-xs text-muted">{t("gmao.kpi.unallocated", { v: money(x.unallocated) })}</p>}
            </section>
            <details className="text-xs text-muted"><summary className="cursor-pointer">{t("gmao.kpi.definitions")}</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5">{(["availability", "mtbf", "mttr", "response", "preventive", "budget", "failureRate", "preventiveShare", "backlog", "costPerEquipment", "costToValue", "ranking"] as const).map((x) => <li key={x}>{t(`gmao.def.${x}`)}</li>)}</ul></details>
          </div>
        );
      })()}

      {tab === "parc" && (() => {
        const rows = (data.x.parc ?? []) as Record<string, unknown>[];
        const list = rows.slice(0, PAGE_SIZE);
        return (
          <>
            {canEdit && <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
              <AddEquipmentByCode projectId={id} />
              <EquipmentImport organizations={data.options.organizations ?? []} sites={data.options.sites ?? []} projects={[]} projectId={id} />
              <CreateRecordButton kind="equipment" title={t("bio.equipment.new")} label={t("bio.equipment.new")} options={data.options} context={ctx} />
            </div>}
            <FilterBar action={`/biomedical/bases/${id}`} q={sp.q} persistKey={`gmao-parc-${id}`} hidden={{ tab: "parc" }} selects={[
              { name: "site", label: t("fields.site_id"), value: sp.site ?? "", options: data.options.sites ?? [] },
              { name: "status", label: t("fields.status"), value: sp.status ?? "", options: EQUIPMENT_STATUSES.map((s) => ({ value: s, label: t(`enums.equipmentStatus.${s}`) })) },
              { name: "crit", label: t("fields.criticality"), value: sp.crit ?? "", options: CRITICALITIES.map((s) => ({ value: s, label: t(`enums.criticality.${s}`) })) },
            ]} />
            {list.length === 0 ? <EmptyState title={t("gmao.parc.empty")} /> : (
              <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
                { key: "code", header: t("fields.code"), className: "font-mono text-xs", render: (r) => <Link href={`/biomedical/equipment/${r.id}`} className="text-accent hover:underline">{String(r.code)}</Link> },
                { key: "des", header: t("fields.designation"), render: (r) => <Link href={`/biomedical/equipment/${r.id}`} className="font-medium hover:underline">{String(r.designation)}
                  <span className="block text-xs font-normal text-muted">{[r.manufacturer, r.model, r.serial_number ? `SN ${r.serial_number}` : null].filter(Boolean).join(" · ")}</span></Link> },
                { key: "site", header: t("fields.site_id"), hideOnMobile: true, render: (r) => [r.site_name, r.location_name].filter(Boolean).join(" — ") || "—" },
                { key: "st", header: t("fields.status"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="equipmentStatus" value={String(r.status)} />
                  {r.blocked ? <Badge tone="danger">{t("bio.equipment.blocked")}</Badge> : null}</span> },
                { key: "crit", header: t("fields.criticality"), hideOnMobile: true, render: (r) => <StatusBadge kind="criticality" value={String(r.criticality)} /> },
                { key: "due", header: t("fields.next_due_on"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => r.next_due
                  ? <span className={String(r.next_due) < todayIso ? "text-danger" : undefined}>{d(r.next_due)}</span> : "—" },
                ...(canEdit ? [{ key: "x", header: "", className: "text-right", render: (r: Record<string, unknown>) => <BioDelete kind="projectEquipment" id={id} extra={String(r.id)} label={t("gmao.parc.detach")} /> }] : []),
              ]} />
            )}
            <Pagination page={page} hasMore={rows.length > PAGE_SIZE} basePath={`/biomedical/bases/${id}`} params={{ tab: "parc", q: sp.q, site: sp.site, status: sp.status, crit: sp.crit }} />
          </>
        );
      })()}

      {tab === "sites" && (() => {
        const s = data.x.sites as Awaited<ReturnType<typeof loadBaseSites>>;
        const all = ((data.x.allSites as { sites?: { value: string; label: string }[] }).sites ?? []).filter((o) => !s.sites.some((x) => x.id === o.value && x.linked));
        return (
          <div className="space-y-4">
            {canManage && <div className="flex flex-wrap items-center justify-end gap-2">
              <ProjectSiteLink projectId={id} sites={all} />
              <CreateRecordButton kind="site" title={t("resources.newSite")} label={t("resources.newSite")} size="sm" variant="ghost" options={data.options} />
              <CreateRecordButton kind="location" title={t("resources.newLocation")} label={t("resources.newLocation")} size="sm" variant="ghost" options={data.options} />
            </div>}
            {s.sites.length === 0 ? <EmptyState title={t("gmao.sites.empty")} /> : s.sites.map((site) => (
              <Card key={String(site.id)}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">{String(site.name)}<span className="ml-2 text-xs font-normal text-muted">{[site.city, site.country].filter(Boolean).join(", ")}</span></h3>
                  <span className="inline-flex items-center gap-2 text-sm">
                    <Link href={`/biomedical/bases/${id}?tab=parc&site=${site.id}`} className="text-accent hover:underline">{t("gmao.sites.nEq", { n: Number(site.n_eq) })}</Link>
                    {Number(site.n_down) > 0 ? <Badge tone="danger">{t("gmao.sites.nDown", { n: Number(site.n_down) })}</Badge> : null}
                    {!site.linked ? <Badge tone="warn">{t("gmao.sites.notLinked")}</Badge> : canManage ? <ProjectSiteUnlink projectId={id} siteId={String(site.id)} /> : null}
                  </span>
                </div>
                {(() => {
                  const locs = s.locations.filter((l) => l.site_id === site.id);
                  return locs.length ? (
                    <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
                      {locs.map((l) => <li key={String(l.id)} className="flex justify-between gap-2 rounded bg-surface-2 px-2 py-1">
                        <span>{String(l.name)} <span className="text-xs text-muted">{t(`enums.locationKind.${l.kind}`)}</span></span><span className="tabular-nums text-muted">{Number(l.n_eq)}</span></li>)}
                    </ul>) : <p className="mt-2 text-xs text-muted">{t("gmao.sites.noLocations")}</p>;
                })()}
              </Card>
            ))}
            {s.noSite > 0 && <p className="text-sm text-muted">{t("gmao.sites.noSite", { n: s.noSite })}</p>}
          </div>
        );
      })()}

      {tab === "planning" && (() => {
        const rows = data.x.planning as Awaited<ReturnType<typeof loadPlanning>>;
        const months = Array.from({ length: 12 }, (_, m) => fmt.dateTime(new Date(Date.UTC(year, m, 1)), { month: "short", timeZone: "UTC" }));
        const cls = { done: "bg-ok/20 text-ok", late: "bg-danger/15 text-danger", planned: "bg-accent/15 text-accent" } as const;
        const sym = { done: "✓", late: "!", planned: "●" } as const;
        return (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex flex-wrap gap-3 text-xs text-muted">{(["done", "late", "planned"] as const).map((k) => <span key={k}><span className={cn("mr-1 inline-block w-5 rounded text-center", cls[k])}>{sym[k]}</span>{t(`gmao.planning.${k}`)}</span>)}</p>
              {yearNav}
            </div>
            {rows.length === 0 ? <EmptyState title={t("gmao.planning.empty")}>{t("gmao.planning.hint")}</EmptyState> : (
              <div tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-surface focus-visible:outline-2 focus-visible:outline-accent">
                <table className="w-full text-sm">
                  <caption className="sr-only">{t("gmao.tabs.planning")} {year}</caption>
                  <thead className="bg-surface-2 text-xs text-muted"><tr>
                    <th scope="col" className="px-3 py-2 text-left font-medium">{t("fields.equipment_id")}</th>
                    {months.map((m) => <th key={m} scope="col" className="w-10 px-1 py-2 text-center font-medium">{m}</th>)}
                  </tr></thead>
                  <tbody>{rows.map((r) => (
                    <tr key={String(r.id)} className="border-t border-border">
                      <th scope="row" className="px-3 py-1.5 text-left font-normal">
                        <Link href={`/biomedical/equipment/${r.equipment_id}`} className="hover:underline"><span className="font-mono text-xs text-muted">{String(r.code)}</span> {String(r.designation)}</Link>
                        <span className="block text-xs text-muted">{String(r.label)} · {t("bio.maintenance.every", { n: Number(r.periodicity_months) })}{r.site_name ? ` · ${r.site_name}` : ""}</span>
                      </th>
                      {r.cells.map((c, m) => <td key={m} className="px-1 py-1.5 text-center">{c ? <span className={cn("inline-block w-6 rounded text-xs", cls[c])} title={t(`gmao.planning.${c}`)}>{sym[c]}<span className="sr-only">{t(`gmao.planning.${c}`)}</span></span> : null}</td>)}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>
        );
      })()}

      {tab === "demandes" && (() => {
        const rows = data.x.orders as Awaited<ReturnType<typeof loadWorkOrders>>;
        return (
          <>
            {canEdit && <div className="mb-3 flex justify-end">
              <CreateRecordButton kind="workOrder" title={t("gmao.wo.new")} label={t("gmao.wo.new")} options={data.options} context={ctx} defaults={{ reported_at: dtLocal(now) }} />
            </div>}
            <FilterBar action={`/biomedical/bases/${id}`} q={sp.q} persistKey={`gmao-wo-${id}`} hidden={{ tab: "demandes" }} selects={[
              { name: "status", label: t("fields.status"), value: sp.status ?? "", options: [...WO_STATUSES.map((s) => ({ value: s, label: t(`enums.woStatus.${s}`) })), { value: "all", label: t("common.all") }] },
              { name: "priority", label: t("fields.priority"), value: sp.priority ?? "", options: WO_PRIORITIES.map((s) => ({ value: s, label: t(`enums.woPriority.${s}`) })) },
            ]} />
            {rows.length === 0 ? <EmptyState title={t("gmao.wo.empty")} /> : (
              <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
                { key: "t", header: t("fields.title"), render: (r) => <>
                  {canEdit && ["demande", "planifie", "en_cours", "resolu"].includes(String(r.status))
                    ? <EditRecordTrigger kind="workOrder" title={`${r.code} — ${r.title}`} initial={{ ...r, reported_at: dtLocal(r.reported_at) }} context={ctx} options={data.options}>{String(r.title)}</EditRecordTrigger>
                    : <span className="font-medium">{String(r.title)}</span>}
                  <span className="block text-xs text-muted">{[r.code, r.eq_code ? `${r.eq_code} ${r.eq_designation}` : null, r.requested_by ? t("gmao.wo.by", { name: String(r.requested_by) }) : null].filter(Boolean).join(" · ")}</span>
                  {r.itv_code ? <Link href={`/biomedical/interventions/${r.intervention_id}`} className="text-xs text-accent hover:underline">{String(r.itv_code)}</Link> : null}
                  {r.resolution ? <span className="block text-xs text-muted">✓ {String(r.resolution)}</span> : null}
                  {r.reject_reason ? <span className="block text-xs text-muted">✗ {String(r.reject_reason)}</span> : null}
                </> },
                { key: "p", header: t("fields.priority"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="woPriority" value={String(r.priority)} />
                  {r.equipment_down ? <Badge tone="danger">{t("gmao.wo.down")}</Badge> : null}</span> },
                { key: "d", header: t("gmao.wo.reported"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => <>{dt(r.reported_at)}
                  {isLate(r as unknown as WoLite, data.targets, now) ? <span className="block"><Badge tone="warn">{t("gmao.wo.lateBadge", { h: data.targets[r.priority as keyof typeof data.targets] })}</Badge></span> : null}
                  {r.resolved_at ? <span className="block text-xs text-muted">→ {dt(r.resolved_at)}</span> : null}</> },
                { key: "a", header: t("gmao.wo.assignee"), hideOnMobile: true, render: (r) => <>{String(r.assignee_name ?? "—")}{r.planned_on ? <span className="block text-xs text-muted">{d(r.planned_on)}</span> : null}</> },
                { key: "s", header: t("fields.status"), render: (r) => <StatusBadge kind="woStatus" value={String(r.status)} /> },
                ...(canEdit ? [{ key: "x", header: "", className: "text-right", render: (r: Record<string, unknown>) =>
                  <WorkOrderActions id={String(r.id)} status={r.status as WoStatus} hasIntervention={!!r.intervention_id} /> }] : []),
              ]} />
            )}
          </>
        );
      })()}

      {tab === "interventions" && (() => {
        const rows = data.x.itv as Record<string, unknown>[];
        return (
          <>
            {canEdit && <div className="mb-3 flex justify-end">
              <CreateRecordButton kind="intervention" title={t("bio.itv.new")} label={t("bio.itv.new")} options={data.options} context={ctx} defaults={{ started_on: todayIso }} />
            </div>}
            {rows.length === 0 ? <EmptyState title={t("bio.itv.empty")} /> : (
              <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
                { key: "t", header: t("fields.title"), render: (r) => <Link href={`/biomedical/interventions/${r.id}`} className="font-medium hover:underline">{String(r.title)}
                  <span className="block text-xs font-normal text-muted">{[r.code, r.wo_code, (r.types as string[]).map((x) => t(`enums.interventionType.${x}`)).join(", ")].filter(Boolean).join(" · ")}</span></Link> },
                { key: "d", header: t("fields.started_on"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => d(r.started_on) },
                { key: "h", header: t("fields.duration_hours"), hideOnMobile: true, className: "text-right", render: (r) => (r.duration_hours ? hrs(Number(r.duration_hours)) : "—") },
                { key: "s", header: t("fields.status"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="interventionStatus" value={String(r.status)} />
                  {r.result ? <StatusBadge kind="interventionResult" value={String(r.result)} /> : null}</span> },
              ]} />
            )}
          </>
        );
      })()}

      {tab === "atelier" && (() => {
        const w = data.x.workshop as Awaited<ReturnType<typeof loadWorkshop>>;
        const today = todayIso;
        return (
          <>
            <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {([["open", String(w.kpis.open)], ["waitingParts", String(w.kpis.waitingParts)],
                ["avgDays", w.kpis.avgDays === null ? "—" : t("gmao.workshop.days", { n: fmt.number(w.kpis.avgDays, { maximumFractionDigits: 1 }) })],
                ["repairRate", pctf(w.kpis.repairRate)]] as [string, string][]).map(([k, v]) => (
                <Card key={k}><dl><dt className="text-xs text-muted">{t(`gmao.workshop.kpi.${k}`, { year })}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{v}</dd></dl></Card>
              ))}
            </div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted">{t("gmao.workshop.hint")}</span>
              <span className="inline-flex items-center gap-3">{yearNav}
                {canEdit && <CreateRecordButton kind="workshopJob" title={t("gmao.workshop.new")} label={t("gmao.workshop.new")} context={ctx} options={data.options}
                  defaults={{ received_on: today }} omit={["diagnosis", "repair_done", "returned_to"]} />}</span>
            </div>
            {w.jobs.length === 0 ? <EmptyState title={t("gmao.workshop.empty")} /> : (
              <DataTable rows={w.jobs} rowKey={(r) => String(r.id)} columns={[
                { key: "e", header: t("fields.equipment_id"), render: (r) => <>{canEdit && r.status !== "sorti"
                  ? <EditRecordTrigger kind="workshopJob" title={`${r.code} — ${r.eq_code}`} initial={r} context={ctx} options={data.options}>{`${r.eq_code} — ${r.eq_designation}`}</EditRecordTrigger>
                  : <Link href={`/biomedical/equipment/${r.equipment_id}`} className="hover:underline">{`${r.eq_code} — ${r.eq_designation}`}</Link>}
                  <span className="block text-xs text-muted">{[r.code, r.wo_code, r.received_from].filter(Boolean).join(" · ")}</span>
                  {r.diagnosis ? <span className="block text-xs">{t("gmao.workshop.diag")} : {String(r.diagnosis)}</span> : null}
                  {r.itv_code ? <Link href={`/biomedical/interventions/${r.intervention_id}`} className="block text-xs text-accent underline">{String(r.itv_code)}</Link> : null}</> },
                { key: "d", header: t("gmao.workshop.dates"), className: "whitespace-nowrap", render: (r) => <>{d(r.received_on)}{r.released_on ? <> → {d(r.released_on)}</> : null}</> },
                { key: "s", header: t("fields.status"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="workshopStatus" value={String(r.status)} />
                  {r.outcome ? <StatusBadge kind="workshopOutcome" value={String(r.outcome)} /> : null}</span> },
                ...(canEdit ? [{ key: "a", header: "", className: "text-right", render: (r: Record<string, unknown>) => r.status === "sorti" ? (r.returned_to ? <span className="text-xs text-muted">{String(r.returned_to)}</span> : null)
                  : <WorkshopActions id={String(r.id)} status={String(r.status) as WorkshopStatus} hasIntervention={!!r.intervention_id} today={today} /> }] : []),
              ]} />
            )}
            <p className="mt-2 text-xs"><Link href={link({ all: sp.all === "1" ? undefined : "1" })} className="text-accent underline">{t(sp.all === "1" ? "gmao.workshop.recent" : "gmao.workshop.all")}</Link></p>
          </>
        );
      })()}

      {tab === "stock" && (() => {
        const st = data.x.stock as Awaited<ReturnType<typeof loadStock>>;
        const today = todayIso;
        const value = st.parts.reduce((a, r) => a + (r.pmp !== null ? Number(r.level) * Number(r.pmp) : 0), 0);
        return (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted">{t("gmao.stock.hint")}</p>
              {canEdit && <span className="inline-flex flex-wrap items-center gap-2">
                <CreateRecordButton kind="stockMovement" title={t("gmao.stock.entry")} label={t("gmao.stock.entry")} size="sm" variant="outline" options={data.options}
                  context={{ project_id: id }} defaults={{ moved_on: today, kind: "entree" }} />
                <CreateRecordButton kind="stockLevel" title={t("gmao.stock.follow")} label={t("gmao.stock.follow")} size="sm" variant="outline" options={data.options} context={ctx} />
              </span>}
            </div>
            {canEdit && <StockTransfer projectId={id} parts={data.options.parts ?? []} stores={data.options.projects ?? []} today={today} />}
            <FilterBar action={`/biomedical/bases/${id}`} q={sp.q} persistKey={`gmao-stock-${id}`} hidden={{ tab: "stock" }} />
            {st.parts.length === 0 ? <EmptyState title={t("gmao.stock.empty")} /> : (
              <DataTable rows={st.parts} rowKey={(r) => String(r.id)} columns={[
                { key: "r", header: t("fields.reference"), render: (r) => <><span className="font-mono text-xs">{String(r.reference)}</span> {String(r.designation)}
                  {r.bin ? <span className="block text-xs text-muted">{t("gmao.stock.bin", { bin: String(r.bin) })}</span> : null}</> },
                { key: "l", header: t("gmao.stock.level"), className: "text-right whitespace-nowrap", render: (r) => <span className="inline-flex items-center gap-1">
                  {fmt.number(Number(r.level))} {String(r.unit ?? "")}{r.min_qty !== null && Number(r.min_qty) > 0 && Number(r.level) <= Number(r.min_qty) ? <Badge tone="warn">{t("bio.stock.belowMin")}</Badge> : null}</span> },
                { key: "r", header: t("gmao.stock.reserved"), className: "text-right whitespace-nowrap", render: (r) => Number(r.reserved) > 0
                  ? <>{fmt.number(Number(r.reserved))}<span className="block text-xs text-muted">{t("gmao.stock.available", { n: fmt.number(Number(r.level) - Number(r.reserved)) })}</span></> : "—" },
                { key: "m", header: t("gmao.stock.min"), hideOnMobile: true, className: "text-right", render: (r) => r.level_id && canEdit
                  ? <EditRecordTrigger kind="stockLevel" title={String(r.reference)} initial={{ id: r.level_id, version: r.level_version, project_id: id, part_id: r.id, min_qty: String(r.min_qty), bin: r.bin }} context={ctx} options={data.options}>{fmt.number(Number(r.min_qty))}</EditRecordTrigger>
                  : r.min_qty !== null ? fmt.number(Number(r.min_qty)) : "—" },
                { key: "c", header: t("gmao.stock.central"), hideOnMobile: true, className: "text-right", render: (r) => fmt.number(Number(r.central)) },
                { key: "p", header: t("gmao.stock.pmp"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: (r) => (r.pmp !== null ? money(r.pmp) : "—") },
                { key: "v", header: t("gmao.stock.value"), className: "text-right whitespace-nowrap", render: (r) => (r.pmp !== null ? money(Number(r.level) * Number(r.pmp)) : "—") },
              ]} />
            )}
            <p className="text-sm"><strong>{t("gmao.stock.totalValue")}</strong> : {money(value)} <span className="text-xs text-muted">{t("gmao.budget.currency", { currency })}</span></p>
            <section>
              <h2 className="mb-2 text-sm font-semibold">{t("gmao.stock.moves")}</h2>
              {st.moves.length === 0 ? <p className="text-sm text-muted">—</p> : (
                <DataTable rows={st.moves} rowKey={(r) => String(r.id)} columns={[
                  { key: "d", header: t("fields.moved_on"), className: "whitespace-nowrap", render: (r) => d(r.moved_on) },
                  { key: "p", header: t("fields.part_id"), render: (r) => <><span className="font-mono text-xs">{String(r.reference)}</span> {String(r.designation)}
                    <span className="block text-xs text-muted">{[t(`enums.stockKind.${r.kind}`), r.kind === "transfert" ? t(Number(r.quantity) > 0 ? "gmao.stock.fromX" : "gmao.stock.toX", { store: String(r.other_store ?? "—") === "—" ? t("gmao.stock.central") : String(r.other_store) }) : null, r.notes, r.author].filter(Boolean).join(" · ")}</span>
                    {r.itv_code ? <Link href={`/biomedical/interventions/${r.itv_id}`} className="text-xs text-accent underline">{String(r.itv_code)}</Link> : null}</> },
                  { key: "q", header: t("fields.quantity"), className: "text-right whitespace-nowrap", render: (r) => `${Number(r.quantity) > 0 ? "+" : ""}${fmt.number(Number(r.quantity))} ${r.unit ?? ""}` },
                  { key: "c", header: t("fields.unit_cost"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: (r) => (r.unit_cost !== null ? money(r.unit_cost) : "") },
                ]} />
              )}
            </section>
          </div>
        );
      })()}

      {tab === "documents" && (() => {
        const dd = data.x.docs as Awaited<ReturnType<typeof loadModelDocs>>;
        return (
          <div className="space-y-3">
            <p className="text-xs text-muted">{t("gmao.docs.hint")}</p>
            {dd.withoutMaker > 0 && <p className="text-xs text-muted">{t("gmao.docs.withoutMaker", { n: dd.withoutMaker })}</p>}
            {dd.models.length === 0 ? <EmptyState title={t("gmao.docs.noModel")} /> : dd.models.map((m) => (
              <Card key={String(m.key)}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">{String(m.manufacturer)} {m.model ? String(m.model) : <span className="font-normal text-muted">({t("gmao.docs.noModelName")})</span>}
                    <span className="ml-2 text-xs font-normal text-muted">{[m.family, t("gmao.docs.nEq", { n: Number(m.n) })].filter(Boolean).join(" · ")}</span></h2>
                  {canEdit && <ModelDocUpload manufacturer={String(m.manufacturer)} model={(m.model as string | null) ?? null} />}
                </div>
                {(m.docs as Record<string, unknown>[]).length === 0 ? <p className="mt-1 text-sm text-danger">{t("gmao.docs.missing")}</p> : (
                  <ul className="mt-2 space-y-1 text-sm">{(m.docs as Record<string, unknown>[]).map((doc) => (
                    <li key={String(doc.id)} className="flex flex-wrap items-center gap-2">
                      <Badge tone="info">{t(`enums.modelDocType.${doc.doc_type}`)}</Badge>
                      <a href={`/documents/${doc.document_id}`} className="text-accent underline">{String(doc.title)}</a>
                      <span className="text-xs text-muted">{[doc.revision ? `${t("fields.revision")} ${doc.revision}` : null, doc.language, doc.model ? null : t("gmao.docs.allModels"), String(doc.filename)].filter(Boolean).join(" · ")}</span>
                      {canEdit && <><EditRecordTrigger kind="modelDocument" title={String(doc.title)} initial={doc} className="text-xs text-muted hover:underline">{t("common.edit")}</EditRecordTrigger>
                        <GmaoDelete kind="modelDoc" id={String(doc.id)} /></>}
                    </li>))}</ul>
                )}
              </Card>
            ))}
          </div>
        );
      })()}

      {tab === "referentiels" && (() => {
        const ref = data.x.ref as Awaited<ReturnType<typeof loadReferentials>>;
        const today = todayIso;
        return (
          <div className="space-y-8">
            <section>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{t("gmao.ref.technicians")}</h2>
                {canManage && <CreateRecordButton kind="gmaoTechnician" title={t("gmao.ref.newTechnician")} label={t("gmao.ref.newTechnician")} size="sm" variant="outline" context={ctx} options={data.options} />}
              </div>
              <p className="mb-2 text-xs text-muted">{t("gmao.ref.techniciansHint")}</p>
              {ref.technicians.length === 0 ? <p className="text-sm text-muted">{t("gmao.ref.noTechnician")}</p> : (
                <DataTable rows={ref.technicians} rowKey={(r) => String(r.id)} columns={[
                  { key: "n", header: t("fields.full_name"), render: (r) => <>{canManage
                    ? <EditRecordTrigger kind="gmaoTechnician" title={String(r.full_name)} initial={r} context={ctx} options={data.options}>{String(r.full_name)}</EditRecordTrigger>
                    : String(r.full_name)}{!r.active && <> <Badge tone="neutral">{t("gmao.ref.inactive")}</Badge></>}
                    <span className="block text-xs text-muted">{[r.company, r.user_name].filter(Boolean).join(" · ")}</span></> },
                  { key: "s", header: t("fields.skills"), hideOnMobile: true, render: (r) => (r.skills as string[]).join(", ") || "—" },
                  { key: "h", header: t("fields.habilitations"), hideOnMobile: true, render: (r) => <>{String(r.habilitations ?? "—")}
                    {r.habilitation_expires ? <span className={cn("block text-xs", isoDay(r.habilitation_expires) < today ? "text-danger" : "text-muted")}>
                      {t("gmao.ref.until", { date: d(r.habilitation_expires) })}</span> : null}</> },
                  { key: "r", header: t("fields.hourly_rate"), className: "text-right whitespace-nowrap", render: (r) => (r.hourly_rate !== null ? money(r.hourly_rate) : "—") },
                  { key: "t", header: t("gmao.ref.hours"), className: "text-right whitespace-nowrap", render: (r) => hrs(Number(r.total_hours)) },
                  ...(canManage ? [{ key: "x", header: "", className: "text-right", render: (r: Record<string, unknown>) => <GmaoDelete kind="technician" id={String(r.id)} /> }] : []),
                ]} />
              )}
            </section>
            <section>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{t("gmao.ref.protocols")}</h2>
                {canManage && <CreateRecordButton kind="gmaoProtocol" title={t("gmao.ref.newProtocol")} label={t("gmao.ref.newProtocol")} size="sm" variant="outline" context={ctx} />}
              </div>
              <p className="mb-2 text-xs text-muted">{t("gmao.ref.protocolsHint")}</p>
              {ref.protocols.length === 0 ? <p className="text-sm text-muted">{t("gmao.ref.noProtocol")}</p> : (
                <DataTable rows={ref.protocols} rowKey={(r) => String(r.id)} columns={[
                  { key: "n", header: t("fields.name"), render: (r) => <><Link href={`/biomedical/protocols/${r.id}`} className="font-medium text-accent hover:underline">{String(r.name)}</Link>
                    {!r.active && <> <Badge tone="neutral">{t("gmao.ref.inactive")}</Badge></>}
                    <span className="block text-xs text-muted">{[r.family, r.reference].filter(Boolean).join(" · ")}</span></> },
                  { key: "y", header: t("fields.intervention_type"), render: (r) => t(`enums.interventionType.${r.intervention_type}`) },
                  { key: "v", header: t("fields.revision"), hideOnMobile: true, render: (r) => String(r.revision ?? "—") },
                  { key: "i", header: t("gmao.ref.items"), className: "text-right", render: (r) => String(r.n_items) },
                ]} />
              )}
            </section>
            <section>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{t("gmao.ref.tools")}</h2>
                {canEdit && <CreateRecordButton kind="tool" title={t("gmao.ref.newTool")} label={t("gmao.ref.newTool")} size="sm" variant="outline" context={ctx} options={data.options} />}
              </div>
              <p className="mb-2 text-xs text-muted">{t("gmao.ref.toolsHint")}</p>
              {ref.tools.length === 0 ? <p className="text-sm text-muted">{t("gmao.ref.noTool")}</p> : (
                <DataTable rows={ref.tools} rowKey={(r) => String(r.id)} columns={[
                  { key: "c", header: t("fields.code"), className: "font-mono text-xs", render: (r) => <Link href={`/biomedical/tools/${r.id}`} className="text-accent hover:underline">{String(r.code)}</Link> },
                  { key: "d", header: t("fields.designation"), render: (r) => <>{String(r.designation)}<span className="block text-xs text-muted">
                    {[t(`enums.toolKind.${r.kind}`), r.manufacturer, r.model, r.serial_number, r.project_id ? null : t("gmao.ref.shared")].filter(Boolean).join(" · ")}</span></> },
                  { key: "s", header: t("fields.status"), render: (r) => <StatusBadge kind="toolStatus" value={String(r.status)} /> },
                  { key: "v", header: t("gmao.ref.validity"), render: (r) => {
                    const v = toolValidity({ kind: String(r.kind), status: String(r.status), calibration_due_on: (r.due as string | null) ?? null }, today);
                    return <span className="inline-flex flex-wrap items-center gap-1"><StatusBadge kind="toolValidity" value={v} />
                      {r.due ? <span className="text-xs text-muted">{d(r.due)}</span> : null}</span>;
                  } },
                ]} />
              )}
            </section>
          </div>
        );
      })()}

      {tab === "budget" && (() => {
        const b = data.x.budget as Awaited<ReturnType<typeof loadBudget>>;
        const rate = data.settings?.hourly_rate as string | undefined;
        return (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted">{t("gmao.budget.labour", { h: fmt.number(Number(b.totalHours), { maximumFractionDigits: 1 }), cost: money(b.labour?.toString() ?? 0), rate: rate ? money(rate) : "—" })}
                {b.unpricedHours > 0 && <span className="block text-danger">{t("gmao.budget.unpriced", { h: fmt.number(b.unpricedHours, { maximumFractionDigits: 1 }) })}</span>}
                <span className="block">{t("gmao.budget.parts", { value: money(b.partsValue.toString()) })}{b.unvaluedParts > 0 ? ` · ${t("gmao.budget.unvaluedParts", { n: b.unvaluedParts })}` : ""}</span></p>
              {yearNav}
            </div>
            <section>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{t("gmao.budget.title", { year })}</h2>
                {canManage && <CreateRecordButton kind="gmaoBudgetLine" title={t("gmao.budget.newLine")} label={t("gmao.budget.newLine")} size="sm" variant="outline" context={ctx} defaults={{ year: String(year) }} />}
              </div>
              <DataTable rows={COST_CATEGORIES.map((c) => ({ c, ...b.byCat[c]! }))} rowKey={(r) => r.c} columns={[
                { key: "c", header: t("gmao.budget.category"), render: (r) => r.line && canManage
                  ? <EditRecordTrigger kind="gmaoBudgetLine" title={t(`enums.costCategory.${r.c}`)} initial={r.line} context={ctx}>{t(`enums.costCategory.${r.c}`)}</EditRecordTrigger>
                  : t(`enums.costCategory.${r.c}`) },
                { key: "p", header: t("gmao.budget.planned"), className: "text-right whitespace-nowrap", render: (r) => (r.line ? money(r.planned.toString()) : "—") },
                { key: "a", header: t("gmao.budget.actual"), className: "text-right whitespace-nowrap", render: (r) => money(r.actual.toString()) },
                { key: "g", header: t("gmao.budget.gap"), className: "text-right whitespace-nowrap", render: (r) => {
                  if (!r.line) return "—";
                  const gap = r.planned.minus(r.actual);
                  return <span className={gap.lt(0) ? "text-danger" : undefined}>{money(gap.toString())}{r.planned.gt(0) ? ` (${pctf(Number(r.actual.div(r.planned)))})` : ""}</span>;
                } },
                ...(canManage ? [{ key: "x", header: "", className: "text-right", render: (r: { line: Record<string, unknown> | null }) => (r.line ? <GmaoDelete kind="budget" id={String(r.line.id)} /> : null) }] : []),
              ]} />
              <p className="mt-2 text-sm"><strong>{t("gmao.budget.total")}</strong> : {money(b.actual.toString())} / {money(b.planned.toString())}
                <span className="ml-3 text-xs text-muted">{(["preventif", "correctif", "autre"] as const).map((n) => `${t(`enums.costNature.${n}`)} ${money(b.byNature[n].toString())}`).join(" · ")}</span></p>
            </section>
            <section>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{t("gmao.budget.costs")}</h2>
                {canEdit && <CreateRecordButton kind="maintenanceCost" title={t("gmao.budget.newCost")} label={t("gmao.budget.newCost")} size="sm" variant="outline" context={ctx} options={data.options}
                  defaults={{ incurred_on: todayIso }} />}
              </div>
              {b.costs.length === 0 ? <p className="text-sm text-muted">{t("gmao.budget.noCosts")}</p> : (
                <DataTable rows={b.costs} rowKey={(r) => String(r.id)} columns={[
                  { key: "l", header: t("fields.label"), render: (r) => <>{canEdit
                    ? <EditRecordTrigger kind="maintenanceCost" title={String(r.label)} initial={r} context={ctx} options={data.options}>{String(r.label)}</EditRecordTrigger>
                    : String(r.label)}<span className="block text-xs text-muted">{[t(`enums.costCategory.${r.category}`), t(`enums.costNature.${r.nature}`), r.eq_code, r.wo_code].filter(Boolean).join(" · ")}</span></> },
                  { key: "d", header: t("fields.incurred_on"), className: "whitespace-nowrap", render: (r) => d(r.incurred_on) },
                  { key: "a", header: t("fields.amount"), className: "text-right whitespace-nowrap", render: (r) => money(r.amount) },
                  ...(canEdit ? [{ key: "x", header: "", className: "text-right", render: (r: Record<string, unknown>) => <GmaoDelete kind="cost" id={String(r.id)} /> }] : []),
                ]} />
              )}
              <p className="mt-2 text-xs text-muted">{t("gmao.budget.currency", { currency })}</p>
            </section>
          </div>
        );
      })()}
    </>
  );
}
