import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { PROJECT_STATUSES, PROJECT_TYPES } from "@/lib/domain/enums";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";

export const metadata = { title: "Projets" };
type SP = { q?: string; status?: string; type?: string; entity?: string; page?: string; new?: string };

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("projects.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const status = (PROJECT_STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : null;
  const type = (PROJECT_TYPES as readonly string[]).includes(sp.type ?? "") ? sp.type! : null;
  const entity = sp.entity && /^[0-9a-f-]{36}$/.test(sp.entity) ? sp.entity : null;
  const canCreate = can(user.role, "projects.create");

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
      ORDER BY p.updated_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`,
  }));
  const list = rows.slice(0, PAGE_SIZE);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <PageHeader title={t("projects.title")}
        actions={<div className="flex flex-wrap items-center gap-3">
          <Link href="/projects/planning" className="text-sm text-accent hover:underline">{t("planning.open")}</Link>
          {canCreate && <CreateRecordButton kind="project" title={t("projects.new")} label={t("projects.new")} options={options} defaultOpen={sp.new === "1"} />}
        </div>} />
      <FilterBar action="/projects" q={sp.q} persistKey="projects" selects={[
        { name: "status", label: t("fields.status"), value: status ?? "", options: PROJECT_STATUSES.map((s) => ({ value: s, label: t(`enums.projectStatus.${s}`) })) },
        { name: "type", label: t("fields.project_type"), value: type ?? "", options: PROJECT_TYPES.map((s) => ({ value: s, label: t(`enums.projectType.${s}`) })) },
        { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: options.entities ?? [] },
      ]} />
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
      <Pagination page={page} hasMore={rows.length > PAGE_SIZE} basePath="/projects" params={{ q: sp.q, status: status ?? undefined, type: type ?? undefined, entity: entity ?? undefined }} />
    </>
  );
}
