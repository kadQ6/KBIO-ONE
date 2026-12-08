import { FavoriteButton } from "@/components/favorites/favorites-client";
import { isFavorite } from "@/lib/queries/favorites";
import Link from "next/link";
import { Gantt, buildGanttRows } from "@/components/planning/gantt";
import { ganttWindow, ganttZoomFor } from "@/lib/domain/gantt";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { RecordForm } from "@/components/records/record-form";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { RiskBadge, StatusBadge } from "@/components/status-badges";
import { Badge, Card, EmptyState } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { PROJECT_TABS, TAB_LOT, type ProjectTab } from "@/lib/domain/projects";
import type { ProjectStatus } from "@/lib/domain/enums";
import { loadOptions } from "@/lib/queries/options";
import { can } from "@/lib/auth/permissions";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess, type IoKind } from "@/lib/data-io/engine";
import { cn, isoDay } from "@/lib/utils";
import { FinanceTab, loadProjectFinanceTab } from "./finance-tab";
import { PurchasesTab, loadPurchases } from "./purchases-tab";
import { TechniqueTab, loadTechnique } from "./technique-tab";
import { DocumentsTab, loadDocuments } from "./documents-tab";
import { ReportingTab, loadReports } from "./reporting-tab";
import { ProjectSiteLink, ProjectSiteUnlink } from "@/components/gmao/gmao-client";
import { ActionStatusSelect, RemoveMemberButton, StatusChanger, TabToggle } from "./project-client";

const HIDEABLE = new Set<ProjectTab>(["technique", "achats", "finances", "documents", "reporting", "risques", "planning"]);
type R = Record<string, unknown>;

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; budget?: string }> }) {
  const user = await requirePage("projects.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const today = new Date().toISOString().slice(0, 10);

  const data = await dbAsCurrentUser(async (tx) => {
    const [project] = await tx`
      SELECT p.*, o.name AS client_name, le.code AS entity_code, le.name AS entity_name, u.full_name AS manager_name,
             app.project_manage_ok(p.tenant_id, p.id) AS can_manage, app.project_write_ok(p.tenant_id, p.id) AS can_write
      FROM projects p JOIN legal_entities le ON le.id = p.legal_entity_id
      LEFT JOIN organizations o ON o.id = p.client_org_id LEFT JOIN users u ON u.id = p.manager_id
      WHERE p.id = ${id}`;
    if (!project) return null;
    const hidden = new Set(project.hidden_tabs as string[]);
    const denied = new Set<string>();
    if (!can(user.role, "purchases.view")) denied.add("achats");
    if (!can(user.role, "finance.project")) denied.add("finances");
    if (!can(user.role, "biomedical.view")) denied.add("technique");
    const requested = PROJECT_TABS.includes(sp.tab as ProjectTab) ? (sp.tab as ProjectTab) : "synthese";
    const tab: ProjectTab = hidden.has(requested) || denied.has(requested) ? "synthese" : requested;
    const options = await loadOptions(tx, ["users", "sites", "milestones", "organizations", "entities"], { projectId: id });
    const counts = (await tx`SELECT
        (SELECT count(*)::int FROM actions WHERE project_id = ${id} AND status IN ('a_faire','en_cours','bloquee')) AS open_actions,
        (SELECT count(*)::int FROM risks WHERE project_id = ${id} AND status <> 'clos') AS open_risks,
        (SELECT count(*)::int FROM reservations WHERE project_id = ${id} AND status <> 'levee' AND is_blocking) AS blocking,
        (SELECT title || '|' || due_date FROM milestones WHERE project_id = ${id} AND status NOT IN ('atteint','annule') ORDER BY due_date LIMIT 1) AS next_ms`)[0]!;
    const q: Record<string, R[]> = {};
    let purchases: Awaited<ReturnType<typeof loadPurchases>> | null = null;
    let finance: Awaited<ReturnType<typeof loadProjectFinanceTab>> | null = null;
    let technique: Awaited<ReturnType<typeof loadTechnique>> | null = null;
    let documents: Awaited<ReturnType<typeof loadDocuments>> | null = null;
    let reports: Awaited<ReturnType<typeof loadReports>> | null = null;
    if (tab === "synthese") {
      q.activities = await tx`SELECT a.*, u.full_name AS author FROM activities a LEFT JOIN users u ON u.id = a.created_by WHERE project_id = ${id} ORDER BY occurred_on DESC, created_at DESC LIMIT 5`;
      q.history = await tx`SELECT h.*, u.full_name AS author FROM project_status_history h LEFT JOIN users u ON u.id = h.changed_by WHERE project_id = ${id} ORDER BY id DESC LIMIT 10`;
      q.sites = await tx`SELECT s.id, s.name FROM project_sites ps JOIN sites s ON s.id = ps.site_id WHERE ps.project_id = ${id} ORDER BY s.name`;
      q.allSites = await tx`SELECT s.id, s.name FROM sites s WHERE s.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM project_sites ps WHERE ps.project_id = ${id} AND ps.site_id = s.id) ORDER BY s.name LIMIT 1000`;
    } else if (tab === "journal") {
      q.activities = await tx`SELECT a.*, u.full_name AS author, s.name AS site_name FROM activities a LEFT JOIN users u ON u.id = a.created_by LEFT JOIN sites s ON s.id = a.site_id
        WHERE a.project_id = ${id} ORDER BY occurred_on DESC, a.created_at DESC LIMIT 100`;
    } else if (tab === "planning") {
      q.milestones = await tx`SELECT m.*, m.due_date::text AS due_iso, m.achieved_on::text AS achieved_iso, dep.due_date::text AS depends_due, u.full_name AS owner_name, dep.title AS depends_title FROM milestones m LEFT JOIN users u ON u.id = m.owner_id
        LEFT JOIN milestones dep ON dep.id = m.depends_on WHERE m.project_id = ${id} ORDER BY m.due_date`;
    } else if (tab === "actions") {
      q.actions = await tx`SELECT a.*, u.full_name AS owner_name FROM actions a LEFT JOIN users u ON u.id = a.owner_id
        WHERE a.project_id = ${id} ORDER BY (a.status IN ('faite','annulee')), a.priority, a.due_date NULLS LAST LIMIT 200`;
    } else if (tab === "risques") {
      q.risks = await tx`SELECT r.*, u.full_name AS owner_name FROM risks r LEFT JOIN users u ON u.id = r.owner_id WHERE r.project_id = ${id} ORDER BY (r.status = 'clos'), r.criticity DESC`;
      q.reservations = await tx`SELECT r.*, s.name AS site_name, u.full_name AS lifted_by_name FROM reservations r LEFT JOIN sites s ON s.id = r.site_id LEFT JOIN users u ON u.id = r.lifted_by
        WHERE r.project_id = ${id} ORDER BY (r.status = 'levee'), r.is_blocking DESC, r.created_at DESC`;
    } else if (tab === "achats") {
      purchases = await loadPurchases(tx, id);
    } else if (tab === "documents") {
      documents = await loadDocuments(tx, id, user.userId);
    } else if (tab === "reporting") {
      reports = await loadReports(tx, id);
    } else if (tab === "technique") {
      technique = await loadTechnique(tx, id);
    } else if (tab === "finances") {
      finance = await loadProjectFinanceTab(tx, id, sp.budget);
    } else if (tab === "equipe") {
      q.members = await tx`SELECT pm.*, u.full_name, u.email FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ${id} ORDER BY pm.project_role, u.full_name`;
    }
    return { project, tab, hidden, denied, options, counts, q, purchases, finance, technique, documents, reports };
  });
  if (!data) notFound();
  const fav = await dbAsCurrentUser((tx) => isFavorite(tx, "project", id));
  const { project: p, tab, hidden, denied, options, counts, q, purchases, finance, technique, documents, reports } = data;
  const canWrite = !!p.can_write;
  const canManage = !!p.can_manage;
  const ctx = { project_id: id };
  const visibleTabs = PROJECT_TABS.filter((x) => !hidden.has(x) && !denied.has(x));
  const [msTitle, msDue] = counts.next_ms ? String(counts.next_ms).split("|") : [];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-xs text-muted"><Link href="/projects" className="hover:underline">{t("projects.title")}</Link> / {p.code}</p>
          <div className="flex flex-wrap items-center gap-3"><h1 className="mt-1 text-xl font-semibold tracking-tight">{p.title}</h1><FavoriteButton kind="project" id={id} initial={fav} /></div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            <StatusBadge kind="projectStatus" value={p.status} />
            <span>{t(`enums.projectType.${p.project_type}`)}</span>
            {p.client_name && <span>· {p.client_name}</span>}
            <span>· {p.entity_code}</span>
            {p.country && <span>· {p.country}</span>}
          </div>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <StatusChanger projectId={id} status={p.status as ProjectStatus} />
            <EditRecordTrigger kind="project" title={t("projects.editProject")} initial={p as R} options={options}
              className="inline-flex h-8 items-center rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>
          </div>
        )}
      </div>

      <nav className="mb-5 flex gap-1 overflow-x-auto border-b border-border" aria-label={t("projects.title")}>
        {visibleTabs.map((x) => (
          <Link key={x} href={`/projects/${id}?tab=${x}`} aria-current={tab === x ? "page" : undefined}
            className={cn("whitespace-nowrap border-b-2 px-3 py-2 text-sm", tab === x ? "border-accent font-medium" : "border-transparent text-muted hover:border-border hover:text-fg")}>
            {t(`projects.tabs.${x}`)}
          </Link>
        ))}
      </nav>

      {/* Barre « Fichiers » de l'onglet : export / import limités au projet, dépôt de documents vers K'Inbox */}
      {(TAB_IO[tab] !== undefined) && (() => {
        const k = TAB_IO[tab];
        const acc = k ? dataAccess(user.role, k) : { canExport: false, canImport: false, canDeposit: can(user.role, "inbox.use") };
        return <div className="mb-3 flex justify-end"><DataMenu kind={k ?? undefined} projectId={id} {...acc} canImport={acc.canImport && canWrite} /></div>;
      })()}

      {tab === "synthese" && (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { label: t("projects.openActions"), value: counts.open_actions, href: "actions", alert: false },
                { label: t("projects.openRisks"), value: counts.open_risks, href: "risques", alert: false },
                { label: t("projects.blockingReservations"), value: counts.blocking, href: "risques", alert: counts.blocking > 0 },
              ].map((k) => (
                <Link key={k.label} href={`/projects/${id}?tab=${k.href}`} className="rounded-lg border border-border bg-surface p-3 hover:bg-surface-2">
                  <p className="text-xs text-muted">{k.label}</p>
                  <p className={cn("text-2xl font-semibold", k.alert && "text-danger")}>{k.value}</p>
                </Link>
              ))}
              <Link href={`/projects/${id}?tab=planning`} className="rounded-lg border border-border bg-surface p-3 hover:bg-surface-2">
                <p className="text-xs text-muted">{t("projects.nextMilestone")}</p>
                {msTitle ? <p className={cn("text-sm font-medium", msDue! < today && "text-danger")}>{msTitle}<span className="block text-xs text-muted">{d(msDue)}</span></p>
                  : <p className="text-sm text-muted">{t("projects.noMilestone")}</p>}
              </Link>
            </div>
            <Card>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                {[
                  [t("projects.client"), p.client_name ?? "—"], [t("projects.entity"), `${p.entity_code} — ${p.entity_name}`],
                  [t("projects.manager"), p.manager_name ?? "—"], [t("projects.dates"), `${d(p.start_date)} → ${d(p.end_date)}`],
                  [t("fields.currency"), p.currency], [t("fields.contract_ref"), p.contract_ref ?? "—"],
                ].map(([k, v]) => <div key={String(k)}><dt className="text-xs text-muted">{k}</dt><dd>{String(v)}</dd></div>)}
                <div className="sm:col-span-2">
                  <dt className="text-xs text-muted">{t("projects.sites")}</dt>
                  <dd>
                    {(q.sites ?? []).length === 0 ? "—" : (
                      <ul className="flex flex-wrap gap-2">
                        {(q.sites ?? []).map((s) => (
                          <li key={String(s.id)} className="inline-flex items-center gap-1 rounded border border-border pl-2">{String(s.name)}
                            {canManage && p.status !== "cloture_final" ? <ProjectSiteUnlink projectId={id} siteId={String(s.id)} /> : <span className="pr-2" />}</li>
                        ))}
                      </ul>
                    )}
                    {canManage && p.status !== "cloture_final" && (q.allSites ?? []).length > 0 && <div className="mt-2">
                      <ProjectSiteLink projectId={id} sites={(q.allSites ?? []).map((s) => ({ value: String(s.id), label: String(s.name) }))} />
                    </div>}
                  </dd>
                </div>
              </dl>
              {p.description && <p className="mt-4 whitespace-pre-wrap border-t border-border pt-3 text-sm">{p.description}</p>}
            </Card>
            <Card>
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold">{t("projects.tabs.journal")}</h2>
                <Link href={`/projects/${id}?tab=journal`} className="text-sm text-accent hover:underline">{t("common.seeAll")}</Link>
              </div>
              {(q.activities ?? []).length === 0 ? <p className="text-sm text-muted">{t("projects.journalEmpty")}</p> : (
                <ul className="space-y-2 text-sm">
                  {q.activities!.map((a) => (
                    <li key={String(a.id)}><span className="text-xs text-muted">{d(a.occurred_on)} · {t(`enums.activityKind.${a.kind}`)} · {String(a.author ?? "")}</span>
                      <p className="line-clamp-2">{String(a.title ? `${a.title} — ` : "")}{String(a.body)}</p></li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
          <Card>
            <h2 className="mb-2 text-sm font-semibold">{t("projects.statusHistory")}</h2>
            <ol className="space-y-2 text-sm">
              {(q.history ?? []).map((h) => (
                <li key={String(h.id)}>
                  <span className="text-xs text-muted">{fmt.dateTime(new Date(String(h.changed_at)), { dateStyle: "short", timeStyle: "short" })} · {String(h.author ?? "")}</span>
                  <p>{h.from_status ? `${t(`enums.projectStatus.${h.from_status}`)} → ` : ""}{t(`enums.projectStatus.${h.to_status}`)}</p>
                  {h.reason ? <p className="text-xs text-muted">{String(h.reason)}</p> : null}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      )}

      {tab === "journal" && (
        <div className="grid gap-4 lg:grid-cols-5">
          {canWrite && (
            <Card className="lg:col-span-2 lg:self-start">
              <h2 className="mb-3 text-sm font-semibold">{t("projects.journalQuick")}</h2>
              <RecordForm kind="activity" context={ctx} options={options} />
            </Card>
          )}
          <div className={cn("space-y-3", canWrite ? "lg:col-span-3" : "lg:col-span-5")}>
            {(q.activities ?? []).length === 0 ? <EmptyState title={t("projects.journalEmpty")} /> : q.activities!.map((a) => (
              <Card key={String(a.id)}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted">{d(a.occurred_on)} · <Badge tone={a.kind === "decision" ? "accent" : a.kind === "incident" ? "danger" : "neutral"}>{t(`enums.activityKind.${a.kind}`)}</Badge> · {String(a.author ?? "")}{a.site_name ? ` · ${a.site_name}` : ""}</p>
                  {canWrite && (
                    <div className="flex gap-1">
                      <CreateRecordButton kind="action" title={t("projects.newAction")} label={t("projects.createActionFrom")} size="sm" variant="ghost"
                        context={{ project_id: id, source_activity_id: String(a.id) }} options={options} />
                      <CreateRecordButton kind="risk" title={t("projects.newRisk")} label={t("projects.createRiskFrom")} size="sm" variant="ghost"
                        context={{ project_id: id, source_activity_id: String(a.id) }} options={options} />
                      <EditRecordTrigger kind="activity" title={t("common.edit")} initial={a} context={ctx} options={options}
                        className="inline-flex h-8 items-center rounded-md px-3 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>
                    </div>
                  )}
                </div>
                {a.title ? <p className="mt-1 font-medium">{String(a.title)}</p> : null}
                <p className="mt-1 whitespace-pre-wrap text-sm">{String(a.body)}</p>
                {a.decided_by ? <p className="mt-1 text-xs text-muted">{t("fields.decided_by")} : {String(a.decided_by)}</p> : null}
              </Card>
            ))}
          </div>
        </div>
      )}

      {tab === "planning" && (
        <>
          {canWrite && <div className="mb-3 flex justify-end"><CreateRecordButton kind="milestone" title={t("projects.newMilestone")} label={t("projects.newMilestone")} context={ctx} options={options} /></div>}
          {(q.milestones ?? []).length > 0 && (() => {
            const w = ganttWindow(today, "mois");
            const dates = q.milestones!.map((m) => String(m.due_iso)).sort();
            // Marge de 3 semaines autour des jalons extrêmes : aucun losange collé au bord
            const pad = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
            const from = dates[0]! < w.from ? pad(dates[0]!, -21) : w.from;
            const to = dates.at(-1)! > w.to ? pad(dates.at(-1)!, 21) : w.to;
            const rows = buildGanttRows([{ id, code: String(p.code), title: String(p.title), start_date: null, end_date: null }],
              q.milestones!.map((m) => ({ id: String(m.id), project_id: id, title: String(m.title), due_date: String(m.due_iso), status: String(m.status),
                achieved_on: (m.achieved_iso as string) ?? null, depends_due: (m.depends_due as string) ?? null })),
              today, { late: (n) => t("planning.lateBy", { days: n }), health: (h) => t(`planning.health.${h}`), withProjects: false });
            return <div className="mb-4"><Gantt rows={rows} from={from} to={to} zoom={ganttZoomFor(from, to)} today={today} /></div>;
          })()}
          {(q.milestones ?? []).length === 0 ? <EmptyState title={t("projects.milestonesEmpty")} /> : (
            <DataTable rows={q.milestones!} rowKey={(r) => String(r.id)}
              rowClassName={(r) => (isoDay(r.due_date) < today && !["atteint", "annule"].includes(String(r.status)) ? "bg-danger/5" : undefined)}
              columns={[
                { key: "due", header: t("fields.due_date"), className: "whitespace-nowrap", render: (r) => d(r.due_date) },
                { key: "title", header: t("fields.title"), render: (r) => canWrite
                  ? <EditRecordTrigger kind="milestone" title={String(r.title)} initial={r} context={ctx} options={options}>{String(r.title)}</EditRecordTrigger>
                  : String(r.title) },
                { key: "status", header: t("fields.status"), render: (r) => <>
                  <StatusBadge kind="milestoneStatus" value={String(r.status)} />
                  {isoDay(r.due_date) < today && !["atteint", "annule"].includes(String(r.status)) && <span className="ml-1"><Badge tone="danger">{t("projects.overdue")}</Badge></span>}
                </> },
                { key: "owner", header: t("fields.owner_id"), hideOnMobile: true, render: (r) => String(r.owner_name ?? "—") },
                { key: "dep", header: t("fields.depends_on"), hideOnMobile: true, render: (r) => String(r.depends_title ?? "—") },
                { key: "link", header: "", hideOnMobile: true, render: (r) => r.external_url ? <a href={String(r.external_url)} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">↗</a> : null },
              ]} />
          )}
        </>
      )}

      {tab === "actions" && (
        <>
          {canWrite && <div className="mb-3 flex justify-end"><CreateRecordButton kind="action" title={t("projects.newAction")} label={t("projects.newAction")} context={ctx} options={options} /></div>}
          {(q.actions ?? []).length === 0 ? <EmptyState title={t("projects.actionsEmpty")} /> : (
            <DataTable rows={q.actions!} rowKey={(r) => String(r.id)} columns={[
              { key: "prio", header: t("fields.priority"), render: (r) => <Badge tone={r.priority === 1 ? "danger" : r.priority === 2 ? "warn" : "neutral"}>P{String(r.priority)}</Badge> },
              { key: "title", header: t("fields.title"), render: (r) => <>
                <EditRecordTrigger kind="action" title={String(r.title)} initial={r} context={ctx} options={options}>{String(r.title)}</EditRecordTrigger>
                {r.blocked_reason ? <span className="block text-xs text-danger">{String(r.blocked_reason)}</span> : null}
              </> },
              { key: "owner", header: t("fields.owner_id"), hideOnMobile: true, render: (r) => String(r.owner_name ?? "—") },
              { key: "due", header: t("fields.due_date"), render: (r) => <span className={r.due_date && isoDay(r.due_date) < today && !["faite", "annulee"].includes(String(r.status)) ? "text-danger" : undefined}>{d(r.due_date)}</span> },
              { key: "status", header: t("fields.status"), render: (r) => <ActionStatusSelect id={String(r.id)} status={String(r.status)} /> },
            ]} />
          )}
        </>
      )}

      {tab === "risques" && (
        <div className="space-y-6">
          <section>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold">{t("projects.risks")}</h2>
              {canWrite && <CreateRecordButton kind="risk" title={t("projects.newRisk")} label={t("projects.newRisk")} context={ctx} options={options} size="sm" />}
            </div>
            {(q.risks ?? []).length === 0 ? <EmptyState title={t("projects.risksEmpty")} /> : (
              <DataTable rows={q.risks!} rowKey={(r) => String(r.id)} columns={[
                { key: "crit", header: t("fields.criticity"), render: (r) => <RiskBadge criticity={Number(r.criticity)} /> },
                { key: "title", header: t("fields.title"), render: (r) => canWrite
                  ? <EditRecordTrigger kind="risk" title={String(r.title)} initial={r} context={ctx} options={options}>{String(r.title)}</EditRecordTrigger> : String(r.title) },
                { key: "pi", header: "P × I", hideOnMobile: true, render: (r) => `${r.probability} × ${r.impact}` },
                { key: "mit", header: t("fields.mitigation"), hideOnMobile: true, render: (r) => <span className="line-clamp-2">{String(r.mitigation ?? "—")}</span> },
                { key: "owner", header: t("fields.owner_id"), hideOnMobile: true, render: (r) => String(r.owner_name ?? "—") },
                { key: "status", header: t("fields.status"), render: (r) => <StatusBadge kind="riskStatus" value={String(r.status)} /> },
              ]} />
            )}
          </section>
          <section>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold">{t("projects.reservations")}</h2>
              {canWrite && <CreateRecordButton kind="reservation" title={t("projects.newReservation")} label={t("projects.newReservation")} context={ctx} options={options} size="sm" />}
            </div>
            {(q.reservations ?? []).length === 0 ? <EmptyState title={t("projects.reservationsEmpty")} /> : (
              <DataTable rows={q.reservations!} rowKey={(r) => String(r.id)} columns={[
                { key: "title", header: t("fields.title"), render: (r) => <>
                  {canWrite ? <EditRecordTrigger kind="reservation" title={String(r.title)} initial={r} context={ctx} options={options}>{String(r.title)}</EditRecordTrigger> : String(r.title)}
                  {r.is_blocking ? <span className="ml-2"><Badge tone="danger">{t("fields.is_blocking")}</Badge></span> : null}
                </> },
                { key: "loc", header: t("fields.location_text"), hideOnMobile: true, render: (r) => [r.site_name, r.location_text].filter(Boolean).join(" · ") || "—" },
                { key: "act", header: t("fields.action_required"), hideOnMobile: true, render: (r) => <span className="line-clamp-2">{String(r.action_required ?? "—")}</span> },
                { key: "status", header: t("fields.status"), render: (r) => <>
                  <StatusBadge kind="reservationStatus" value={String(r.status)} />
                  {r.lifted_by_name ? <span className="block text-xs text-muted">{String(r.lifted_by_name)} · {d(r.lifted_at)}</span> : null}
                </> },
              ]} />
            )}
          </section>
        </div>
      )}

      {tab === "equipe" && (
        <>
          {canManage && <div className="mb-3 flex justify-end"><CreateRecordButton kind="projectMember" title={t("projects.addMember")} label={t("projects.addMember")} context={ctx} options={options} /></div>}
          <DataTable rows={q.members ?? []} rowKey={(r) => String(r.user_id)} columns={[
            { key: "name", header: t("settings.member.name"), render: (r) => <span className="font-medium">{String(r.full_name)}</span> },
            { key: "email", header: t("settings.member.email"), hideOnMobile: true, render: (r) => String(r.email) },
            { key: "role", header: t("fields.project_role"), render: (r) => t(`enums.projectRole.${r.project_role}`) },
            { key: "act", header: "", className: "text-right", render: (r) => canManage ? <RemoveMemberButton projectId={id} userId={String(r.user_id)} /> : null },
          ]} />
        </>
      )}

      {tab === "achats" && purchases && (
        <PurchasesTab projectId={id} currency={String(p.currency)} data={purchases} canEdit={can(user.role, "purchases.edit") && p.status !== "cloture_final"} canApprove={can(user.role, "purchases.approve")} canSend={can(user.role, "purchases.send")} />
      )}

      {tab === "technique" && technique && <TechniqueTab projectId={id} data={technique} canEdit={can(user.role, "biomedical.edit") && canWrite && p.status !== "cloture_final"} />}

      {tab === "reporting" && reports && <ReportingTab projectId={id} rows={reports} canEdit={canWrite} />}
      {tab === "documents" && documents && <DocumentsTab projectId={id} data={documents} canEdit={canWrite} canInbox={can(user.role, "inbox.use")} />}
      {tab === "finances" && finance && <FinanceTab projectId={id} currency={String(p.currency)} data={finance} canEdit={can(user.role, "finance.edit")} />}

      {TAB_LOT[tab] !== undefined && (
        <EmptyState title={t(`projects.tabs.${tab}`)} action={canManage && HIDEABLE.has(tab) ? <TabToggle projectId={id} tab={tab} hidden={false} label={t("projects.hideTab")} /> : undefined}>
          {t("projects.tabPending", { lot: TAB_LOT[tab]! })}
        </EmptyState>
      )}

      {canManage && hidden.size > 0 && (
        <p className="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs text-muted">
          {t("projects.hiddenTabs")} :
          {[...hidden].map((h) => <span key={h} className="inline-flex items-center">{t(`projects.tabs.${h}`)} <TabToggle projectId={id} tab={h} hidden label={t("projects.showTab")} /></span>)}
        </p>
      )}
    </>
  );
}

/** Type de données échangé par onglet (null : dépôt de documents seul). */
const TAB_IO: Partial<Record<ProjectTab, IoKind | null>> = { journal: "activity", planning: "milestone", actions: "action", risques: "risk", finances: "budgetLine", documents: null };
