import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { ScopeNote } from "@/components/shell/scope-bar";
import { periodStart } from "@/lib/domain/scope";
import { scopedFilters } from "@/lib/scope";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton } from "@/components/records/record-panel";
import { RiskBadge, StatusBadge } from "@/components/status-badges";
import { PROJECT_VIEWS, ProjectTabs, type ProjectView } from "@/components/projects/project-tabs";
import { ProjectsDashboard } from "@/components/projects/projects-dashboard";
import { TodayActionControls } from "@/app/(app)/today/today-client";
import { Badge, EmptyState, PageHeader } from "@/components/ui/feedback";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess } from "@/lib/data-io/engine";
import type { Role } from "@/lib/auth/permissions";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { PROJECT_STATUSES, PROJECT_TYPES } from "@/lib/domain/enums";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("projects");
type SP = { q?: string; status?: string; type?: string; entity?: string; page?: string; new?: string; view?: string; project?: string; kind?: string; owner?: string; reset?: string };
const ACTIVITY_KINDS = ["note", "evenement", "decision", "reunion", "visite", "incident", "livraison"] as const;

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("projects.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const status = (PROJECT_STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : null;
  const type = (PROJECT_TYPES as readonly string[]).includes(sp.type ?? "") ? sp.type! : null;
  const canCreate = can(user.role, "projects.create");
  // Sans vue : tableau de bord, sauf si une recherche, un filtre, une page ou une création est demandé (liste)
  const listAsked = Boolean(sp.q || sp.status || sp.type || sp.entity || sp.page || sp.reset || sp.new);
  const view: ProjectView = sp.view === "liste" ? "portefeuille"
    : (PROJECT_VIEWS as readonly string[]).includes(sp.view ?? "") && sp.view !== "planning" ? (sp.view as ProjectView)
    : listAsked ? "portefeuille" : "tableau";
  if (view === "journal" || view === "actions" || view === "risques") return <CrossProjectView view={view} sp={sp} userId={user.userId} role={user.role} />;
  if (view === "tableau") {
    const dsc = await scopedFilters(sp, ["entity", "country", "project"] as const);
    const options = canCreate ? await dbAsCurrentUser((tx) => loadOptions(tx, ["entities", "organizations", "users"])) : {};
    return (
      <>
        <PageHeader title={t("projects.title")} description={t("projectsDash.description")}
          actions={<div className="flex flex-wrap gap-2"><DataMenu canImport={false} canDeposit={can(user.role, "inbox.use")} />
            {canCreate && <CreateRecordButton kind="project" title={t("projects.new")} label={t("projects.new")} options={options} />}</div>} />
        <ProjectTabs current="tableau" />
        <ScopeNote applied={dsc.applied} />
        <ProjectsDashboard scope={{ entity: dsc.entity, country: dsc.country, project: dsc.project }} />
      </>
    );
  }

  // Mêmes dimensions de périmètre que le tableau de bord (entité, pays, projet) + période
  const sc = await scopedFilters(sp, ["entity", "country", "project", "period"] as const);
  const entity = sc.entity;
  const since = periodStart(sc.period, await serverToday());
  const { rows, options } = await dbAsCurrentUser(async (tx) => ({
    options: await loadOptions(tx, canCreate ? ["entities", "organizations", "users"] : ["entities"]),
    rows: await tx`
      SELECT p.id, p.code, p.title, p.status, p.project_type, p.country, p.end_date,
             o.name AS client_name, le.code AS entity_code, u.full_name AS manager_name,
             (SELECT m.title || '|' || m.due_date FROM milestones m WHERE m.project_id = p.id AND m.status NOT IN ('atteint','annule') ORDER BY m.due_date LIMIT 1) AS next_ms,
             (SELECT count(*)::int FROM actions a WHERE a.project_id = p.id AND a.status IN ('a_faire','en_cours','bloquee')) AS open_actions
      FROM projects p
      JOIN legal_entities le ON le.id = p.legal_entity_id
      LEFT JOIN organizations o ON o.id = p.client_org_id
      LEFT JOIN users u ON u.id = p.manager_id
      WHERE p.archived_at IS NULL
        AND ${tsq ? tx`p.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
        AND ${status ? tx`p.status = ${status}` : tx`p.status NOT IN ('cloture_final','annule')`}
        AND ${type ? tx`p.project_type = ${type}` : tx`true`}
        AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`}
        AND ${sc.country ? tx`p.country = ${sc.country}` : tx`true`}
        AND ${sc.project ? tx`p.id = ${sc.project}` : tx`true`}
        AND ${since ? tx`(p.end_date IS NULL OR p.end_date >= ${since})` : tx`true`}
      ORDER BY p.updated_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`,
  }));
  const list = rows.slice(0, PAGE_SIZE);
  const today = await serverToday();

  return (
    <>
      <PageHeader title={t("projects.title")}
        actions={<div className="flex flex-wrap gap-2"><DataMenu kind="project" {...dataAccess(user.role, "project")} />
          {canCreate && <CreateRecordButton kind="project" title={t("projects.new")} label={t("projects.new")} options={options} defaultOpen={sp.new === "1"} />}</div>} />
      <ProjectTabs current="portefeuille" />
      <FilterBar action="/projects" q={sp.q} persistKey="projects" hidden={{ view: "liste" }} selects={[
        { name: "status", label: t("fields.status"), value: status ?? "", options: PROJECT_STATUSES.map((s) => ({ value: s, label: t(`enums.projectStatus.${s}`) })) },
        { name: "type", label: t("fields.project_type"), value: type ?? "", options: PROJECT_TYPES.map((s) => ({ value: s, label: t(`enums.projectType.${s}`) })) },
        { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: options.entities ?? [] },
      ]} />
      <ScopeNote applied={sc.applied} />
      {list.length === 0 ? <EmptyState title={sp.q || status || type || entity ? t("resources.emptyFiltered") : t("projects.empty")} /> : (
        <DataTable rows={list} rowKey={(r) => r.id} columns={[
          { key: "code", header: t("fields.code"), className: "whitespace-nowrap font-mono text-xs", render: (r) => <Link href={`/projects/${r.id}`} className="text-accent hover:underline">{r.code}</Link> },
          { key: "title", header: t("fields.title"), render: (r) => (
            <Link href={`/projects/${r.id}`} className="font-medium hover:underline">{r.title}
              <span className="block text-xs font-normal text-muted">{[r.client_name, r.entity_code, r.country].filter(Boolean).join(" · ")}</span>
            </Link>) },
          { key: "type", header: t("fields.project_type"), hideOnMobile: true, render: (r) => t(`enums.projectType.${r.project_type}`) },
          { key: "status", header: t("fields.status"), render: (r) => <StatusBadge kind="projectStatus" value={r.status} /> },
          { key: "manager", header: t("projects.manager"), hideOnMobile: true, render: (r) => r.manager_name ?? "—" },
          { key: "ms", header: t("projects.nextMilestone"), hideOnMobile: true, render: (r) => {
            if (!r.next_ms) return <span className="text-muted">—</span>;
            const [title, due] = String(r.next_ms).split("|");
            return <span className={due! < today ? "text-danger" : undefined}>{title} · {fmt.dateTime(new Date(due!), { dateStyle: "short" })}</span>;
          } },
          { key: "actions", header: t("projects.openActions"), hideOnMobile: true, className: "text-right", render: (r) => r.open_actions },
        ]} />
      )}
      <Pagination page={page} hasMore={rows.length > PAGE_SIZE} basePath="/projects" params={{ view: "liste", q: sp.q, status: status ?? undefined, type: type ?? undefined, entity: entity ?? undefined }} />
    </>
  );
}

/** Vues transverses (tous les projets visibles, RLS) : journal de bord, actions ouvertes, risques et réserves. */
async function CrossProjectView({ view, sp, userId, role }: { view: Exclude<ProjectView, "tableau" | "portefeuille" | "planning">; sp: SP; userId: string; role: Role }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const project = sp.project && /^[0-9a-f-]{36}$/.test(sp.project) ? sp.project : null;
  const kind = (ACTIVITY_KINDS as readonly string[]).includes(sp.kind ?? "") ? sp.kind! : null;
  const mine = sp.owner === "me";
  const today = await serverToday();
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const off = (page - 1) * PAGE_SIZE;

  const data = await dbAsCurrentUser(async (tx) => {
    const options = await loadOptions(tx, ["projects", "users"]);
    if (view === "journal") {
      const rows = await tx`SELECT a.id, a.kind, a.occurred_on::text AS occurred_on, a.title, left(a.body, 280) AS body, a.decided_by,
          p.id AS project_id, p.code, s.name AS site_name, u.full_name AS author
        FROM activities a JOIN projects p ON p.id = a.project_id LEFT JOIN sites s ON s.id = a.site_id LEFT JOIN users u ON u.id = a.created_by
        WHERE p.archived_at IS NULL AND ${tsq ? tx`a.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
          AND ${project ? tx`a.project_id = ${project}` : tx`true`} AND ${kind ? tx`a.kind = ${kind}` : tx`true`}
        ORDER BY a.occurred_on DESC, a.created_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${off}`;
      return { options, rows, reservations: [] as Record<string, unknown>[] };
    }
    if (view === "actions") {
      const rows = await tx`SELECT a.id, a.title, a.status, a.priority, a.due_date::text AS due_date, a.project_id, a.version, a.owner_id, a.description,
          a.blocked_reason, a.external_url, a.source_activity_id, p.code AS project_code, u.full_name AS owner_name
        FROM actions a LEFT JOIN projects p ON p.id = a.project_id LEFT JOIN users u ON u.id = a.owner_id
        WHERE a.status IN ('a_faire','en_cours','bloquee') AND ${tsq ? tx`a.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
          AND ${project ? tx`a.project_id = ${project}` : tx`true`} AND ${mine ? tx`a.owner_id = ${userId}` : tx`true`}
        ORDER BY a.due_date NULLS LAST, a.priority DESC, a.created_at LIMIT ${PAGE_SIZE + 1} OFFSET ${off}`;
      return { options, rows, reservations: [] as Record<string, unknown>[] };
    }
    // Projets archivés exclus (comme les tableaux de bord) ; total exact affiché même au-delà de la limite d'affichage
    const rows = await tx`SELECT r.id, r.title, r.probability, r.impact, r.criticity, r.mitigation, r.status, r.due_date::text AS due_date,
        p.id AS project_id, p.code, u.full_name AS owner_name, (count(*) OVER ())::int AS total
      FROM risks r JOIN projects p ON p.id = r.project_id LEFT JOIN users u ON u.id = r.owner_id
      WHERE r.status <> 'clos' AND p.status NOT IN ('cloture_final','annule') AND p.archived_at IS NULL AND ${project ? tx`r.project_id = ${project}` : tx`true`}
        AND ${sp.q ? tx`app.norm(r.title) LIKE app.norm(${"%" + sp.q + "%"})` : tx`true`}
      ORDER BY r.criticity DESC, r.due_date NULLS LAST LIMIT 200`;
    const reservations = await tx`SELECT x.id, x.title, x.is_blocking, x.status, x.action_required, x.created_at, p.id AS project_id, p.code, s.name AS site_name,
        (count(*) OVER ())::int AS total
      FROM reservations x JOIN projects p ON p.id = x.project_id LEFT JOIN sites s ON s.id = x.site_id
      WHERE x.status <> 'levee' AND p.archived_at IS NULL AND ${project ? tx`x.project_id = ${project}` : tx`true`}
        AND ${sp.q ? tx`app.norm(x.title) LIKE app.norm(${"%" + sp.q + "%"})` : tx`true`}
      ORDER BY x.is_blocking DESC, x.created_at LIMIT 200`;
    return { options, rows, reservations };
  });
  const list = view === "risques" ? data.rows : data.rows.slice(0, PAGE_SIZE);
  const projectSel = { name: "project", label: t("fields.project_id"), value: project ?? "", options: data.options.projects ?? [] };
  const prj = (r: Record<string, unknown>, tab: string) => r.project_id
    ? <Link href={`/projects/${r.project_id}?tab=${tab}`} className="font-mono text-xs text-accent hover:underline">{String(r.code ?? r.project_code)}</Link>
    : <span className="text-muted">—</span>;

  return (
    <>
      <PageHeader title={t("projects.title")} description={t(`projects.viewsHint.${view}`)}
        actions={<DataMenu kind={IO_BY_VIEW[view]} {...dataAccess(role, IO_BY_VIEW[view])} />} />
      <ProjectTabs current={view} />
      <FilterBar action="/projects" q={sp.q} persistKey={`projects-${view}`} hidden={{ view }} selects={[
        projectSel,
        ...(view === "journal" ? [{ name: "kind", label: t("fields.kind"), value: kind ?? "", options: ACTIVITY_KINDS.map((k) => ({ value: k, label: t(`enums.activityKind.${k}`) })) }] : []),
        ...(view === "actions" ? [{ name: "owner", label: t("fields.owner_id"), value: mine ? "me" : "", options: [{ value: "me", label: t("projects.mine") }] }] : []),
      ]} />

      {view === "journal" && (list.length === 0 ? <EmptyState title={t("projects.journalEmpty")} /> : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface text-sm">
          {list.map((a) => (
            <li key={String(a.id)} className="space-y-1 p-3">
              <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>{d(a.occurred_on)}</span>{prj(a, "journal")}
                <Badge tone={a.kind === "decision" ? "info" : a.kind === "incident" ? "danger" : "neutral"}>{t(`enums.activityKind.${a.kind}`)}</Badge>
                {a.site_name ? <span>· {String(a.site_name)}</span> : null}{a.author ? <span>· {String(a.author)}</span> : null}
              </p>
              {a.title ? <p className="font-medium text-fg">{String(a.title)}</p> : null}
              <p className="whitespace-pre-line text-fg/90">{String(a.body)}</p>
            </li>
          ))}
        </ul>
      ))}

      {view === "actions" && (list.length === 0 ? <EmptyState title={t("projects.actionsEmpty")} /> : (
        <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
          { key: "title", header: t("fields.title"), render: (r) => <span className="font-medium">{String(r.title)}
            {r.status === "bloquee" && <span className="ml-1"><Badge tone="danger">{t("enums.actionStatus.bloquee")}</Badge></span>}</span> },
          { key: "prj", header: t("fields.project_id"), render: (r) => prj(r, "actions") },
          { key: "owner", header: t("fields.owner_id"), hideOnMobile: true, render: (r) => (r.owner_name as string) ?? "—" },
          { key: "due", header: t("fields.due_date"), className: "whitespace-nowrap", render: (r) => <span className={r.due_date && String(r.due_date) < today ? "text-danger" : undefined}>{d(r.due_date)}</span> },
          { key: "prio", header: t("fields.priority"), hideOnMobile: true, render: (r) => t(`enums.priority.${r.priority}`) },
          { key: "do", header: "", render: (r) => <TodayActionControls action={r} options={data.options} /> },
        ]} />
      ))}

      {view === "risques" && (
        <div className="space-y-6">
          <section>
            <h2 className="mb-2 text-sm font-semibold">{t("projects.risks")} ({Number(list[0]?.total ?? 0)})</h2>
            {Number(list[0]?.total ?? 0) > list.length && <p role="status" className="mb-2 text-xs text-warn">{t("common.shownOf", { shown: list.length, n: Number(list[0]?.total) })}</p>}
            {list.length === 0 ? <EmptyState title={t("projects.risksEmpty")} /> : (
              <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
                { key: "crit", header: t("fields.criticity"), render: (r) => <RiskBadge criticity={Number(r.criticity)} /> },
                { key: "title", header: t("fields.title"), render: (r) => <span className="font-medium">{String(r.title)}
                  {r.mitigation ? <span className="block text-xs font-normal text-muted">{String(r.mitigation)}</span> : null}</span> },
                { key: "prj", header: t("fields.project_id"), render: (r) => prj(r, "risques") },
                { key: "owner", header: t("fields.owner_id"), hideOnMobile: true, render: (r) => (r.owner_name as string) ?? "—" },
                { key: "due", header: t("fields.due_date"), hideOnMobile: true, render: (r) => d(r.due_date) },
                { key: "status", header: t("fields.status"), render: (r) => t(`enums.riskStatus.${r.status}`) },
              ]} />
            )}
          </section>
          <section>
            <h2 className="mb-2 text-sm font-semibold">{t("projects.reservations")} ({Number(data.reservations[0]?.total ?? 0)})</h2>
            {Number(data.reservations[0]?.total ?? 0) > data.reservations.length && <p role="status" className="mb-2 text-xs text-warn">{t("common.shownOf", { shown: data.reservations.length, n: Number(data.reservations[0]?.total) })}</p>}
            {data.reservations.length === 0 ? <EmptyState title={t("projects.reservationsEmpty")} /> : (
              <DataTable rows={data.reservations} rowKey={(r) => String(r.id)} columns={[
                { key: "title", header: t("fields.title"), render: (r) => <span className="font-medium">{String(r.title)}
                  {r.is_blocking ? <span className="ml-1"><Badge tone="danger">{t("today.reservationTag")}</Badge></span> : null}</span> },
                { key: "prj", header: t("fields.project_id"), render: (r) => prj(r, "risques") },
                { key: "site", header: t("fields.site_id"), hideOnMobile: true, render: (r) => (r.site_name as string) ?? "—" },
                { key: "act", header: t("fields.action_required"), hideOnMobile: true, render: (r) => (r.action_required as string) ?? "—" },
                { key: "status", header: t("fields.status"), render: (r) => t(`enums.reservationStatus.${r.status}`) },
              ]} />
            )}
          </section>
        </div>
      )}
      {view !== "risques" && <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/projects"
        params={{ view, q: sp.q, project: project ?? undefined, kind: kind ?? undefined, owner: mine ? "me" : undefined }} />}
    </>
  );
}

const IO_BY_VIEW = { journal: "activity", actions: "action", risques: "risk" } as const;
