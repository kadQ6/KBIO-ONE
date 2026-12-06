import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { OpportunityKanban, type KanbanCard } from "@/components/business/kanban";
import { Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { OPEN_STAGES, OPPORTUNITY_STAGES, TENDER_STATUSES, type OpportunityStage } from "@/lib/domain/business";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";
import { cn } from "@/lib/utils";

export const metadata = { title: "Business" };
type SP = { view?: string; q?: string; stage?: string; entity?: string; status?: string; page?: string; new?: string; layout?: string };
const VIEWS = ["opportunities", "tenders", "fx"] as const;

export default async function BusinessPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("business.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const view = (VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as (typeof VIEWS)[number]) : "opportunities";
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const stage = (OPPORTUNITY_STAGES as readonly string[]).includes(sp.stage ?? "") ? sp.stage! : null;
  const tstatus = (TENDER_STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : null;
  const entity = sp.entity && /^[0-9a-f-]{36}$/.test(sp.entity) ? sp.entity : null;
  const canEdit = can(user.role, "business.edit");
  const kanban = view === "opportunities" && sp.layout === "kanban";
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy, maximumFractionDigits: 0 });

  const data = await dbAsCurrentUser(async (tx) => {
    const options = await loadOptions(tx, canEdit ? ["entities", "organizations", "users", "opportunities"] : ["entities"]);
    if (view === "opportunities") {
      const counts = await tx<{ stage: string; n: number }[]>`SELECT stage::text, count(*)::int AS n FROM opportunities WHERE archived_at IS NULL GROUP BY stage`;
      const pipeline = await tx<{ currency: string; total: string; weighted: string; n: number }[]>`
        SELECT currency, sum(estimated_amount)::text AS total, sum(estimated_amount * coalesce(probability, 0) / 100)::text AS weighted, count(*)::int AS n
        FROM opportunities WHERE archived_at IS NULL AND stage = ANY(${OPEN_STAGES}::app.opportunity_stage[]) AND estimated_amount IS NOT NULL
        GROUP BY currency ORDER BY currency`;
      if (kanban) {
        // Kanban : toutes les opportunités ouvertes (filtres texte et entité appliqués), sans pagination
        const rows = await tx`
          SELECT o.id, o.title, o.stage::text AS stage, o.currency, o.estimated_amount::float8 AS amount, o.probability, o.next_action,
                 o.next_action_date::text AS next_date, o.go_decision, c.name AS client_name, le.code AS entity_code
          FROM opportunities o JOIN legal_entities le ON le.id = o.legal_entity_id LEFT JOIN organizations c ON c.id = o.client_org_id
          WHERE o.archived_at IS NULL AND o.stage = ANY(${OPEN_STAGES}::app.opportunity_stage[])
            AND ${tsq ? tx`o.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
            AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}
          ORDER BY o.next_action_date NULLS LAST, o.updated_at DESC LIMIT 300`;
        // Colonne « Gagnée » et indicateurs de l'année : gains, taux de transformation (gagnées / closes), relances en retard
        const won = await tx`
          SELECT o.id, o.title, o.currency, o.estimated_amount::float8 AS amount, o.project_id, p.code AS project_code, c.name AS client_name, le.code AS entity_code
          FROM opportunities o JOIN legal_entities le ON le.id = o.legal_entity_id LEFT JOIN organizations c ON c.id = o.client_org_id LEFT JOIN projects p ON p.id = o.project_id
          WHERE o.archived_at IS NULL AND o.stage = 'gagne'
            AND EXISTS (SELECT 1 FROM opportunity_stage_history h WHERE h.opportunity_id = o.id AND h.to_stage = 'gagne' AND h.changed_at >= date_trunc('year', now()))
            AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}
          ORDER BY o.updated_at DESC LIMIT 50`;
        const [stats] = await tx`
          SELECT count(*) FILTER (WHERE x.to_stage = 'gagne')::int AS won, count(*)::int AS closed,
                 (SELECT count(*)::int FROM opportunities o WHERE o.archived_at IS NULL AND o.stage = ANY(${OPEN_STAGES}::app.opportunity_stage[])
                    AND o.next_action_date < current_date AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}) AS late
          FROM (SELECT DISTINCT ON (h.opportunity_id) h.opportunity_id, h.to_stage FROM opportunity_stage_history h JOIN opportunities o ON o.id = h.opportunity_id
                WHERE h.to_stage IN ('gagne','perdu','abandonne') AND h.changed_at >= date_trunc('year', now()) AND o.archived_at IS NULL
                  AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}
                ORDER BY h.opportunity_id, h.changed_at DESC) x`;
        return { options, counts, pipeline, rows, won, stats };
      }
      const rows = await tx`
        SELECT o.id, o.title, o.stage::text AS stage, o.currency, o.estimated_amount, o.probability, o.deadline, o.next_action, o.next_action_date,
               o.country, o.project_id, c.name AS client_name, le.code AS entity_code, u.full_name AS owner_name
        FROM opportunities o JOIN legal_entities le ON le.id = o.legal_entity_id
        LEFT JOIN organizations c ON c.id = o.client_org_id LEFT JOIN users u ON u.id = o.owner_id
        WHERE o.archived_at IS NULL
          AND ${tsq ? tx`o.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
          AND ${stage ? tx`o.stage = ${stage}` : tx`o.stage = ANY(${OPEN_STAGES}::app.opportunity_stage[])`}
          AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}
        ORDER BY o.next_action_date NULLS LAST, o.deadline NULLS LAST, o.updated_at DESC
        LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
      return { options, counts, pipeline, rows };
    }
    if (view === "tenders") {
      const rows = await tx`
        SELECT t.*, b.name AS buyer_name, o.title AS opportunity_title FROM tenders t
        LEFT JOIN organizations b ON b.id = t.buyer_org_id LEFT JOIN opportunities o ON o.id = t.opportunity_id
        WHERE t.archived_at IS NULL
          AND ${tsq ? tx`t.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
          AND ${tstatus ? tx`t.status = ${tstatus}` : tx`t.status <> 'ecarte'`}
        ORDER BY t.deadline NULLS LAST, t.created_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
      return { options, counts: [], pipeline: [], rows };
    }
    const rows = await tx`SELECT * FROM fx_rates ORDER BY rate_date DESC, base_currency, quote_currency LIMIT 200`;
    return { options, counts: [], pipeline: [], rows };
  });
  const list = data.rows.slice(0, PAGE_SIZE);
  const count = (s: string) => data.counts.find((c) => c.stage === s)?.n ?? 0;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <PageHeader title={t("business.title")} actions={canEdit && (
        view === "tenders" ? <CreateRecordButton kind="tender" title={t("business.newTender")} label={t("business.newTender")} options={data.options} />
          : view === "fx" ? <CreateRecordButton kind="fxRate" title={t("business.fx.new")} label={t("business.fx.new")} />
            : <CreateRecordButton kind="opportunity" title={t("business.newOpportunity")} label={t("business.newOpportunity")} options={data.options} defaultOpen={sp.new === "1"} />
      )} />
      <nav className="mb-4 flex gap-1 overflow-x-auto border-b border-border" aria-label={t("business.title")}>
        {VIEWS.map((v) => (
          <Link key={v} href={`/business?view=${v}`} aria-current={view === v ? "page" : undefined}
            className={cn("whitespace-nowrap border-b-2 px-3 py-2 text-sm", view === v ? "border-accent font-medium" : "border-transparent text-muted hover:text-fg")}>
            {v === "fx" ? t("business.fx.title") : t(`business.${v}`)}
          </Link>
        ))}
      </nav>

      {view === "opportunities" && (
        <>
          <div className="mb-4 flex flex-wrap gap-1.5" aria-label={t("business.pipeline")}>
            {OPPORTUNITY_STAGES.map((s) => (
              <Link key={s} href={`/business?stage=${s}`} aria-current={stage === s ? "true" : undefined}
                className={cn("rounded-full border px-2.5 py-1 text-xs", stage === s ? "border-accent bg-accent/10" : "border-border hover:bg-surface-2")}>
                {t(`enums.opportunityStage.${s}`)} <span className="font-semibold">{count(s)}</span>
              </Link>
            ))}
          </div>
          {data.pipeline.length > 0 && (
            <Card className="mb-4">
              <p className="mb-2 text-xs text-muted">{t("business.byCurrency")}</p>
              <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
                {data.pipeline.map((p) => (
                  <div key={p.currency}>
                    <dt className="text-xs text-muted">{p.currency} · {t("business.openCount", { count: p.n })}</dt>
                    <dd className="font-semibold">{money(p.total, p.currency)} <span className="text-xs font-normal text-muted">· {t("business.weighted")} {money(p.weighted, p.currency)}</span></dd>
                  </div>
                ))}
              </dl>
            </Card>
          )}
          <div className="mb-3 flex gap-1 text-sm" role="group" aria-label={t("business.kanban.layout")}>
            {(["list", "kanban"] as const).map((l) => (
              <Link key={l} href={`/business?layout=${l}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}${entity ? `&entity=${entity}` : ""}`}
                aria-current={(kanban ? "kanban" : "list") === l ? "page" : undefined}
                className={cn("rounded-md border px-3 py-1", (kanban ? "kanban" : "list") === l ? "border-accent bg-accent/10 font-medium" : "border-border hover:bg-surface-2")}>
                {t(`business.kanban.${l}`)}
              </Link>
            ))}
          </div>
          {kanban ? (
            <>
              <FilterBar action="/business" q={sp.q} persistKey="business-kanban" hidden={{ layout: "kanban" }} selects={[
                { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: data.options.entities ?? [] },
              ]} />
              {(() => {
                const st = (data as { stats?: Record<string, number> }).stats;
                const won = ((data as { won?: Record<string, unknown>[] }).won ?? []);
                const tile = (label: string, value: string, sub: string, tone?: string) => (
                  <Card><p className="text-xs text-muted">{label}</p><p className={cn("mt-1 text-2xl font-semibold tabular-nums", tone)}>{value}</p><p className="mt-1 text-xs text-muted">{sub}</p></Card>
                );
                const totals = data.pipeline.map((p) => money(p.total, p.currency)).join(" · ") || "—";
                const weighted = data.pipeline.map((p) => money(p.weighted, p.currency)).join(" · ") || "—";
                const openCount = data.pipeline.reduce((n, p) => n + Number(p.n), 0);
                const closed = Number(st?.closed ?? 0), wonN = Number(st?.won ?? 0);
                const rate = closed > 0 ? Math.round((wonN / closed) * 100) : null;
                return (
                  <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                    {tile(t("business.kanban.kpi.total"), totals, t("business.kanban.kpi.totalSub", { count: openCount }))}
                    {tile(t("business.kanban.kpi.weighted"), weighted, t("business.kanban.kpi.weightedSub"))}
                    {tile(t("business.kanban.kpi.won", { year: today.slice(0, 4) }), String(won.length), rate === null ? t("business.kanban.kpi.noRate") : t("business.kanban.kpi.rate", { rate }))}
                    {tile(t("business.kanban.kpi.late"), String(st?.late ?? 0), t("business.kanban.kpi.lateSub"), (st?.late ?? 0) > 0 ? "text-danger" : undefined)}
                  </div>
                );
              })()}
              {data.rows.length === 0 && ((data as { won?: unknown[] }).won ?? []).length === 0 ? <EmptyState title={sp.q || entity ? t("resources.emptyFiltered") : t("business.emptyOpportunities")} /> : (
                <OpportunityKanban stages={OPEN_STAGES} today={today} canEdit={canEdit}
                  won={((data as { won?: Record<string, unknown>[] }).won ?? []).map((w) => ({ id: String(w.id), title: String(w.title), currency: String(w.currency),
                    amount: w.amount === null ? null : Number(w.amount), client: (w.client_name as string) ?? null, entity: String(w.entity_code),
                    projectId: (w.project_id as string) ?? null, projectCode: (w.project_code as string) ?? null }))}
                  cards={data.rows.map((r): KanbanCard => ({
                  id: String(r.id), title: String(r.title), stage: r.stage as OpportunityStage, currency: String(r.currency),
                  amount: r.amount === null ? null : Number(r.amount), probability: r.probability === null ? null : Number(r.probability),
                  client: (r.client_name as string) ?? null, entity: String(r.entity_code), nextAction: (r.next_action as string) ?? null,
                  nextDate: (r.next_date as string) ?? null, goDecision: (r.go_decision as string) ?? null,
                }))} />
              )}
            </>
          ) : (<>
          <FilterBar action="/business" q={sp.q} persistKey="business" selects={[
            { name: "stage", label: t("fields.stage"), value: stage ?? "", options: OPPORTUNITY_STAGES.map((s) => ({ value: s, label: t(`enums.opportunityStage.${s}`) })) },
            { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: data.options.entities ?? [] },
          ]} />
          {list.length === 0 ? <EmptyState title={sp.q || stage || entity ? t("resources.emptyFiltered") : t("business.emptyOpportunities")} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "title", header: t("fields.title"), render: (r) => (
                <Link href={`/business/opportunities/${r.id}`} className="font-medium hover:underline">{String(r.title)}
                  <span className="block text-xs font-normal text-muted">{[r.client_name, r.entity_code, r.country].filter(Boolean).join(" · ")}</span>
                </Link>) },
              { key: "stage", header: t("fields.stage"), render: (r) => <StatusBadge kind="opportunityStage" value={String(r.stage)} /> },
              { key: "amount", header: t("fields.estimated_amount"), hideOnMobile: true, className: "whitespace-nowrap text-right",
                render: (r) => r.estimated_amount ? <>{money(r.estimated_amount, String(r.currency))}{r.probability !== null ? <span className="block text-xs text-muted">{String(r.probability)} %</span> : null}</> : "—" },
              { key: "next", header: t("fields.next_action"), hideOnMobile: true, render: (r) => r.next_action
                ? <span className={r.next_action_date && String(r.next_action_date) < today ? "text-danger" : undefined}>{String(r.next_action)}<span className="block text-xs text-muted">{d(r.next_action_date)}</span></span> : "—" },
              { key: "deadline", header: t("fields.deadline"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => d(r.deadline) },
              { key: "owner", header: t("fields.owner_id"), hideOnMobile: true, render: (r) => String(r.owner_name ?? "—") },
            ]} />
          )}
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/business" params={{ q: sp.q, stage: stage ?? undefined, entity: entity ?? undefined }} />
          </>)}
        </>
      )}

      {view === "tenders" && (
        <>
          <FilterBar action="/business" q={sp.q} persistKey="tenders" hidden={{ view: "tenders" }} selects={[
            { name: "status", label: t("fields.status"), value: tstatus ?? "", options: TENDER_STATUSES.map((s) => ({ value: s, label: t(`enums.tenderStatus.${s}`) })) },
          ]} />
          {list.length === 0 ? <EmptyState title={t("business.emptyTenders")} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "title", header: t("fields.title"), render: (r) => (
                <>{canEdit ? <EditRecordTrigger kind="tender" title={String(r.title)} initial={r} options={data.options}>{String(r.title)}</EditRecordTrigger> : <span className="font-medium">{String(r.title)}</span>}
                  <span className="block text-xs text-muted">{[r.reference, r.buyer_name, r.country, r.funding].filter(Boolean).join(" · ")}</span></>) },
              { key: "status", header: t("fields.status"), render: (r) => <StatusBadge kind="tenderStatus" value={String(r.status)} /> },
              { key: "deadline", header: t("fields.deadline"), className: "whitespace-nowrap",
                render: (r) => r.deadline ? fmt.dateTime(new Date(String(r.deadline)), { dateStyle: "medium", timeStyle: "short" }) : "—" },
              { key: "opp", header: t("fields.opportunity_id"), hideOnMobile: true, render: (r) => r.opportunity_id
                ? <Link href={`/business/opportunities/${r.opportunity_id}`} className="text-accent hover:underline">{String(r.opportunity_title)}</Link> : "—" },
              { key: "src", header: "", hideOnMobile: true, render: (r) => r.source_url ? <a href={String(r.source_url)} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">↗</a> : null },
            ]} />
          )}
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/business" params={{ view: "tenders", q: sp.q, status: tstatus ?? undefined }} />
        </>
      )}

      {view === "fx" && (list.length === 0 ? <EmptyState title={t("business.fx.empty")} /> : (
        <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
          { key: "date", header: t("fields.rate_date"), className: "whitespace-nowrap", render: (r) => d(r.rate_date) },
          { key: "pair", header: `${t("fields.base_currency")} → ${t("fields.quote_currency")}`, className: "font-mono", render: (r) => `1 ${r.base_currency} = ${Number(r.rate)} ${r.quote_currency}` },
          { key: "src", header: t("fields.source"), render: (r) => String(r.source) },
        ]} />
      ))}
    </>
  );
}
