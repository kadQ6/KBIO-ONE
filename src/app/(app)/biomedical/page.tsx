import Link from "next/link";
import { ScopeNote } from "@/components/shell/scope-bar";
import { scopedFilters } from "@/lib/scope";
import { periodStart } from "@/lib/domain/scope";
import { getFormatter, getTranslations } from "next-intl/server";
import { EquipmentImport } from "@/components/biomedical/bio-client";
import { ViewTabs } from "@/components/ui/view-tabs";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess, type IoKind } from "@/lib/data-io/engine";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Badge, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { CRITICALITIES, EQUIPMENT_STATUSES, INTERVENTION_STATUSES, INTERVENTION_TYPES, planState } from "@/lib/domain/biomedical";
import { loadBases, loadParc } from "@/lib/queries/gmao";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";
import { isoDay } from "@/lib/utils";
import { BioDashboard } from "./dashboard-view";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";
import { equipmentAxes, type LifecycleStage } from "@/lib/domain/lifecycle";

export const generateMetadata = titled("biomedical");
type SP = { view?: string; q?: string; status?: string; site?: string; crit?: string; type?: string; page?: string; new?: string; base?: string };
const VIEWS = ["tableau", "parc", "bases", "stock", "interventions", "maintenance", "qualification"] as const;
/** Tableau de bord (par défaut), puis trois rubriques : Inventaire (parc, bases GMAO, stock), Interventions (réalisées, préventif planifié), Qualification (MES, contrôles, autorisations). */
const GROUPS = { tableau: ["tableau"], inventaire: ["parc", "bases", "stock"], interventions: ["interventions", "maintenance"], qualification: ["qualification"] } as const;
type Group = keyof typeof GROUPS;
const pick = <T extends string>(v: string | undefined, list: readonly T[]) => ((list as readonly string[]).includes(v ?? "") ? (v as T) : null);

export default async function BiomedicalPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("biomedical.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  // Sans vue : tableau de bord ; une recherche ou un filtre de parc sans vue explicite garde le parc
  const view = pick(sp.view, VIEWS) ?? (sp.q || sp.status || sp.crit || sp.base || sp.site ? "parc" : "tableau");
  const group = (Object.keys(GROUPS) as Group[]).find((g) => (GROUPS[g] as readonly string[]).includes(view))!;
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const site = sp.site && /^[0-9a-f-]{36}$/.test(sp.site) ? sp.site : null;
  const canEdit = can(user.role, "biomedical.edit");
  const canPlan = can(user.role, "biomedical.validate");
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const today = await serverToday();
  const off = (page - 1) * PAGE_SIZE;

  // Périmètre global : projet → base du parc (paramètre « base »), pays → pays du site ; seulement sur la vue Parc
  // Interventions / qualification : entité, pays, projet, période (date de début) ; maintenance : pays et projet de l'équipement
  const sc = view === "tableau" ? await scopedFilters(sp, ["entity", "country", "project"] as const)
    : view === "parc" ? await scopedFilters({ ...sp, ...("base" in sp ? { project: sp.base } : {}) }, ["entity", "country", "project"] as const)
    : view === "interventions" || view === "qualification" ? await scopedFilters(sp, ["entity", "country", "project", "period"] as const)
    : view === "maintenance" ? await scopedFilters(sp, ["entity", "country", "project"] as const) : null;
  const since = periodStart(sc && "period" in sc ? (sc.period as string | null) : null, today);
  const data = await dbAsCurrentUser(async (tx) => {
    const options = await loadOptions(tx, ["sites", "organizations", "locations", "projects", "parts"]);
    if (view === "tableau") return { options, rows: [] as Record<string, unknown>[], filters: {} };
    if (view === "bases") return { options, rows: [] as Record<string, unknown>[], filters: {}, bases: await loadBases(tx) };
    if (view === "parc") {
      const status = pick(sp.status, EQUIPMENT_STATUSES), crit = pick(sp.crit, CRITICALITIES);
      const base = sp.base === "none" ? "none" : sp.base && /^[0-9a-f-]{36}$/.test(sp.base) ? sp.base : "base" in sp ? null : sc?.project ?? null;
      const rows = await loadParc(tx, { base, q: tsq, status, crit, site, country: sc?.country ?? null, entity: sc?.entity ?? null, limit: PAGE_SIZE + 1, offset: off });
      return { options, rows, filters: { status, crit, base } };
    }
    if (view === "interventions" || view === "qualification") {
      const status = pick(sp.status, INTERVENTION_STATUSES), type = pick(sp.type, INTERVENTION_TYPES);
      const rows = await tx`SELECT i.id, i.code, i.title, i.types, i.status, i.result, i.started_on, i.authorization_status, p.code AS project_code, s.name AS site_name,
          (SELECT count(*)::int FROM intervention_equipment ie WHERE ie.intervention_id = i.id) AS n_eq
        FROM interventions i JOIN projects p ON p.id = i.project_id LEFT JOIN sites s ON s.id = i.site_id
        WHERE ${tsq ? tx`i.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
          AND ${status ? tx`i.status = ${status}` : tx`i.status <> 'annulee'`} AND ${type ? tx`${type} = ANY(i.types)` : tx`true`}
          AND ${site ? tx`i.site_id = ${site}` : tx`true`}
          AND ${sc?.entity ? tx`p.legal_entity_id = ${sc.entity}` : tx`true`} AND ${sc?.project ? tx`i.project_id = ${sc.project}` : tx`true`}
          AND ${sc?.country ? tx`coalesce(s.country, p.country) = ${sc.country}` : tx`true`} AND ${since ? tx`i.started_on >= ${since}::date` : tx`true`}
          AND ${view === "qualification" ? tx`(i.types && ARRAY['mes','controle'] OR i.authorization_status <> 'non_demandee')` : tx`true`}
        ORDER BY (i.status = 'terminee') DESC, i.started_on DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${off}`;
      return { options, rows, filters: { status, type } };
    }
    if (view === "maintenance") {
      const rows = await tx`SELECT mp.*, e.code, e.designation, s.name AS site_name FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id
          LEFT JOIN sites s ON s.id = e.site_id LEFT JOIN projects p ON p.id = e.project_id
        WHERE mp.active AND e.archived_at IS NULL AND ${site ? tx`e.site_id = ${site}` : tx`true`}
          AND ${sc?.entity ? tx`p.legal_entity_id = ${sc.entity}` : tx`true`} AND ${sc?.project ? tx`e.project_id = ${sc.project}` : tx`true`}
          AND ${sc?.country ? tx`s.country = ${sc.country}` : tx`true`}
          AND ${tsq ? tx`e.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
        ORDER BY mp.next_due_on LIMIT ${PAGE_SIZE + 1} OFFSET ${off}`;
      return { options, rows, filters: {} };
    }
    const rows = await tx`SELECT p.*, coalesce((SELECT sum(quantity) FROM stock_movements sm WHERE sm.part_id = p.id), 0)::text AS level,
        (SELECT max(moved_on) FROM stock_movements sm WHERE sm.part_id = p.id) AS last_move
      FROM parts p WHERE p.archived_at IS NULL AND ${sp.q ? tx`(app.norm(p.reference) LIKE ${"%" + sp.q.toLowerCase() + "%"} OR app.norm(p.designation) LIKE app.norm(${"%" + sp.q + "%"}))` : tx`true`}
      ORDER BY p.reference LIMIT ${PAGE_SIZE + 1} OFFSET ${off}`;
    return { options, rows, filters: {} };
  });
  const list = data.rows.slice(0, PAGE_SIZE);
  const siteSel = { name: "site", label: t("fields.site_id"), value: site ?? "", options: data.options.sites ?? [] };

  // Barre « Fichiers » : type de données de la vue courante (tableau de bord, bases : dépôt seul)
  const ioKind: IoKind | null = view === "parc" ? "equipment" : view === "interventions" || view === "qualification" ? "intervention"
    : view === "maintenance" ? "maintenancePlan" : view === "stock" ? "part" : null;
  const actions = view === "tableau" ? (canEdit && <CreateRecordButton kind="intervention" title={t("bio.itv.new")} label={t("bio.itv.new")} options={data.options}
      defaults={{ started_on: today }} defaultOpen={sp.new === "intervention"} />)
    : view === "parc" ? (canEdit && <div className="flex flex-wrap items-center gap-2">
      <EquipmentImport organizations={data.options.organizations ?? []} sites={data.options.sites ?? []} projects={data.options.projects ?? []} />
      <CreateRecordButton kind="equipment" title={t("bio.equipment.new")} label={t("bio.equipment.new")} options={data.options} defaultOpen={sp.new === "equipment"} />
    </div>)
    : view === "interventions" || view === "qualification" ? (canEdit && <CreateRecordButton kind="intervention" title={t("bio.itv.new")} label={t("bio.itv.new")} options={data.options}
        defaults={{ started_on: today }} defaultOpen={sp.new === "intervention"} />)
      : view === "stock" ? (canEdit && <div className="flex gap-2">
          <CreateRecordButton kind="stockMovement" title={t("bio.stock.movement")} label={t("bio.stock.movement")} variant="outline" options={data.options} defaults={{ moved_on: today, kind: "entree" }} />
          <CreateRecordButton kind="part" title={t("bio.stock.newPart")} label={t("bio.stock.newPart")} />
        </div>) : null;

  return (
    <>
      <PageHeader title={t("bio.title")} actions={<div className="flex flex-wrap items-center gap-2">
        {ioKind ? <DataMenu kind={ioKind} {...dataAccess(user.role, ioKind)}
          extra={ioKind === "equipment" ? [{ href: "/biomedical/export", label: t("bio.equipment.export") }] : undefined} />
          : <DataMenu canImport={false} canDeposit={can(user.role, "inbox.use")} />}
        {actions}
      </div>} />
      <ViewTabs label={t("bio.title")} current={group}
        tabs={(Object.keys(GROUPS) as Group[]).map((g) => ({ key: g, label: g === "tableau" ? t("biomedicalDash.tab") : t(`bio.groups.${g}`), href: g === "tableau" ? "/biomedical" : `/biomedical?view=${GROUPS[g][0]}` }))}
        {...(group === "tableau" ? {} : { sub: { current: view, tabs: GROUPS[group].map((v) => ({ key: v, label: t(`bio.views.${v}`), href: `/biomedical?view=${v}` })) } })} />

      {view === "tableau" && <><ScopeNote applied={sc?.applied ?? []} /><BioDashboard role={user.role} scope={{ entity: sc?.entity, country: sc?.country, project: sc?.project }} /></>}

      {view === "bases" && (() => {
        const b = (data as { bases?: Awaited<ReturnType<typeof loadBases>> }).bases!;
        return (
          <>
            <p className="mb-3 text-sm text-muted">{t("gmao.basesHint")}</p>
            {b.rows.length === 0 ? <EmptyState title={t("gmao.noBases")} /> : (
              <DataTable rows={b.rows} rowKey={(r) => String(r.id)} columns={[
                { key: "p", header: t("gmao.col.project"), render: (r) => <Link href={`/biomedical/bases/${r.id}`} className="font-medium hover:underline">
                  <span className="font-mono text-xs text-muted">{String(r.code)}</span> {String(r.title)}
                  <span className="block text-xs font-normal text-muted">{[r.client_name, t(`enums.projectType.${r.project_type}`)].filter(Boolean).join(" · ")}</span></Link> },
                { key: "e", header: t("gmao.col.equipment"), className: "text-right tabular-nums", render: (r) => Number(r.n_eq) },
                { key: "d", header: t("gmao.col.down"), className: "text-right", render: (r) => Number(r.n_down) ? <Badge tone="danger">{Number(r.n_down)}</Badge> : "0" },
                { key: "o", header: t("gmao.col.open"), className: "text-right", render: (r) => Number(r.n_open) ? <Badge tone="warn">{Number(r.n_open)}</Badge> : "0" },
                { key: "l", header: t("gmao.col.late"), hideOnMobile: true, className: "text-right", render: (r) => Number(r.n_late) ? <Badge tone="warn">{Number(r.n_late)}</Badge> : "0" },
              ]} />
            )}
            {b.orphans > 0 && <p className="mt-3 text-sm"><Link href="/biomedical?view=parc&base=none" className="text-accent hover:underline">{t("gmao.orphans", { n: b.orphans })}</Link></p>}
          </>
        );
      })()}

      {view === "parc" && (
        <>
          <FilterBar action="/biomedical" q={sp.q} persistKey="bio-parc" hidden={{ view: "parc" }} selects={[
            { name: "base", label: t("gmao.equipment.base"), value: (data.filters as { base?: string | null }).base ?? "",
              options: [{ value: "none", label: t("gmao.equipment.noBase") }, ...(data.options.projects ?? [])] },
            siteSel,
            { name: "status", label: t("fields.status"), value: data.filters.status ?? "", options: EQUIPMENT_STATUSES.map((s) => ({ value: s, label: t(`enums.equipmentStatus.${s}`) })) },
            { name: "crit", label: t("fields.criticality"), value: (data.filters as { crit?: string }).crit ?? "", options: CRITICALITIES.map((s) => ({ value: s, label: t(`enums.criticality.${s}`) })) },
          ]} />
          <ScopeNote applied={sc?.applied ?? []} />
          {list.length === 0 ? <EmptyState title={sp.q || site ? t("resources.emptyFiltered") : t("bio.equipment.empty")} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "code", header: t("fields.code"), className: "font-mono text-xs", render: (r) => <Link href={`/biomedical/equipment/${r.id}`} className="text-accent hover:underline">{String(r.code)}</Link> },
              { key: "des", header: t("fields.designation"), render: (r) => (
                <Link href={`/biomedical/equipment/${r.id}`} className="font-medium hover:underline">{String(r.designation)}
                  <span className="block text-xs font-normal text-muted">{[r.manufacturer, r.model, r.serial_number ? `SN ${r.serial_number}` : null].filter(Boolean).join(" · ")}</span>
                </Link>) },
              { key: "base", header: t("gmao.equipment.base"), hideOnMobile: true, render: (r) => r.project_id
                ? <Link href={`/biomedical/bases/${r.project_id}`} className="font-mono text-xs text-accent hover:underline">{String(r.project_code)}</Link> : <span className="text-xs text-muted">{t("gmao.equipment.noBase")}</span> },
              { key: "site", header: t("fields.site_id"), hideOnMobile: true, render: (r) => [r.site_name, r.location_name].filter(Boolean).join(" — ") || "—" },
              { key: "st", header: t("fields.status"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="equipmentStatus" value={String(r.status)} />
                {r.blocked ? <Badge tone="danger">{t("bio.equipment.blocked")}</Badge> : null}
                {(() => {
                  // Autorisation clinique et déploiement affichés séparément de l'état technique (0045) ; parc historique = autorisation non vérifiée
                  const ax = equipmentAxes((r.lifecycle_stage as LifecycleStage | null) ?? null, String(r.status), !!r.blocked, !!r.held);
                  const issues = <>{ax.issues.length > 0 && <span title={ax.issues.map((k) => t(`bio.axes.issue.${k}`)).join(" ")}><Badge tone="warn">{t("bio.axes.inconsistent")}</Badge></span>}</>;
                  if (!r.lifecycle_stage) return ax.usable === "non_verifie" ? <span title={t("bio.axes.issue.autorisation_non_verifiee")}><Badge tone="warn">{t("bio.axes.notVerifiedShort")}</Badge></span> : null;
                  return <>
                    <Badge tone={ax.clinical === "autorise" ? "ok" : ax.clinical === "suspendu" ? "warn" : "neutral"}>{t(`bio.axes.cl.${ax.clinical}`)}</Badge>
                    {ax.deployment !== "termine" && <Badge>{t("bio.axes.depShort", { stage: t(`enums.lifecycleStage.${ax.deployment}`) })}</Badge>}
                    {issues}
                  </>;
                })()}</span> },
              { key: "crit", header: t("fields.criticality"), hideOnMobile: true, render: (r) => <StatusBadge kind="criticality" value={String(r.criticality)} /> },
              { key: "due", header: t("fields.next_due_on"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => r.next_due
                ? <span className={String(r.next_due) < today ? "text-danger" : undefined}>{d(r.next_due)}</span> : "—" },
            ]} />
          )}
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/biomedical" params={{ view: "parc", q: sp.q, site: site ?? undefined, status: sp.status, crit: sp.crit, base: sp.base }} />
        </>
      )}

      {(view === "interventions" || view === "qualification") && (
        <>
          {view === "qualification" && <p className="mb-3 text-sm text-muted">{t("bio.qualificationHint")}</p>}
          <FilterBar action="/biomedical" q={sp.q} persistKey={`bio-${view}`} hidden={{ view }} selects={[
            siteSel,
            { name: "status", label: t("fields.status"), value: data.filters.status ?? "", options: INTERVENTION_STATUSES.map((s) => ({ value: s, label: t(`enums.interventionStatus.${s}`) })) },
            { name: "type", label: t("fields.types"), value: (data.filters as { type?: string }).type ?? "", options: INTERVENTION_TYPES.filter((s) => view !== "qualification" || s === "mes" || s === "controle").map((s) => ({ value: s, label: t(`enums.interventionType.${s}`) })) },
          ]} />
          <ScopeNote applied={sc?.applied ?? []} />
          {list.length === 0 ? <EmptyState title={t("bio.itv.empty")} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "t", header: t("fields.title"), render: (r) => (
                <Link href={`/biomedical/interventions/${r.id}`} className="font-medium hover:underline">{String(r.title)}
                  <span className="block text-xs font-normal text-muted">{[r.code, r.project_code, r.site_name, t("bio.itv.nEquipment", { n: Number(r.n_eq) })].filter(Boolean).join(" · ")}</span>
                </Link>) },
              { key: "ty", header: t("fields.types"), hideOnMobile: true, render: (r) => (r.types as string[]).map((x) => t(`enums.interventionType.${x}`)).join(", ") },
              { key: "d", header: t("fields.started_on"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => d(r.started_on) },
              { key: "st", header: t("fields.status"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="interventionStatus" value={String(r.status)} />
                {r.result ? <StatusBadge kind="interventionResult" value={String(r.result)} /> : null}
                {r.authorization_status !== "non_demandee" ? <StatusBadge kind="authorizationStatus" value={String(r.authorization_status)} /> : null}</span> },
            ]} />
          )}
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/biomedical" params={{ view, q: sp.q, site: site ?? undefined, status: sp.status, type: sp.type }} />
        </>
      )}

      {view === "maintenance" && (
        <>
          <FilterBar action="/biomedical" q={sp.q} persistKey="bio-mnt" hidden={{ view: "maintenance" }} selects={[siteSel]} />
          <ScopeNote applied={sc?.applied ?? []} />
          {!canPlan && <p className="mb-2 text-xs text-muted">{t("bio.maintenance.hint")}</p>}
          {list.length === 0 ? <EmptyState title={t("bio.maintenance.empty")} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "eq", header: t("fields.equipment_id"), render: (r) => <Link href={`/biomedical/equipment/${r.equipment_id}`} className="hover:underline">
                <span className="font-mono text-xs text-muted">{String(r.code)}</span> {String(r.designation)}<span className="block text-xs text-muted">{String(r.site_name ?? "")}</span></Link> },
              { key: "l", header: t("fields.label"), render: (r) => <>{String(r.label)}<span className="block text-xs text-muted">{t("bio.maintenance.every", { n: Number(r.periodicity_months) })}</span></> },
              { key: "last", header: t("fields.last_done_on"), hideOnMobile: true, render: (r) => d(r.last_done_on) },
              { key: "next", header: t("fields.next_due_on"), className: "whitespace-nowrap", render: (r) => {
                const st = planState(isoDay(r.next_due_on), today);
                return <span className="inline-flex items-center gap-1">{d(r.next_due_on)} <Badge tone={st === "overdue" ? "danger" : st === "soon" ? "warn" : "ok"}>{t(`bio.maintenance.${st}`)}</Badge></span>;
              } },
            ]} />
          )}
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/biomedical" params={{ view: "maintenance", q: sp.q, site: site ?? undefined }} />
        </>
      )}

      {view === "stock" && (
        <>
          <FilterBar action="/biomedical" q={sp.q} persistKey="bio-stock" hidden={{ view: "stock" }} />
          {list.length === 0 ? <EmptyState title={t("bio.stock.empty")} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "ref", header: t("fields.reference"), className: "font-mono text-xs", render: (r) => String(r.reference) },
              { key: "des", header: t("fields.designation"), render: (r) => String(r.designation) },
              { key: "lvl", header: t("bio.stock.level"), className: "text-right whitespace-nowrap", render: (r) => <span className="inline-flex items-center gap-1">
                {fmt.number(Number(r.level))} {String(r.unit ?? "")}{Number(r.level) <= Number(r.min_qty) && Number(r.min_qty) > 0 ? <Badge tone="warn">{t("bio.stock.belowMin")}</Badge> : null}</span> },
              { key: "min", header: t("fields.min_qty"), hideOnMobile: true, className: "text-right", render: (r) => fmt.number(Number(r.min_qty)) },
              { key: "last", header: t("fields.moved_on"), hideOnMobile: true, render: (r) => d(r.last_move) },
            ]} />
          )}
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/biomedical" params={{ view: "stock", q: sp.q }} />
        </>
      )}
    </>
  );
}
