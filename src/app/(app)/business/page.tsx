import Link from "next/link";
import { redirect } from "next/navigation";
import { ViewTabs } from "@/components/ui/view-tabs";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess, type IoKind } from "@/lib/data-io/engine";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { ScopeNote } from "@/components/shell/scope-bar";
import { periodStart } from "@/lib/domain/scope";
import { scopedFilters } from "@/lib/scope";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { OpportunityKanban, type KanbanCard } from "@/components/business/kanban";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { OPEN_STAGES, OPPORTUNITY_STAGES, TENDER_STATUSES, type OpportunityStage } from "@/lib/domain/business";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";
import { cn, isoDay } from "@/lib/utils";
import { BusinessDashboard } from "./dashboard";
import { serverToday } from "@/lib/time/server";
import { followUp, REMINDER_DAYS } from "@/lib/domain/tender";
import { SupplierSteps } from "./opportunities/[id]/opportunity-client";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("business");
type SP = { view?: string; q?: string; stage?: string; entity?: string; status?: string; page?: string; new?: string; layout?: string };
/** Cartes du kanban (au-delà : signalé) ; cartes « gagnées » affichées (le total reste exact). */
const KANBAN_MAX = 500;
const WON_SHOWN = 50;
const VIEWS = ["tableau", "pipeline", "prospects", "consultations", "relances", "offres"] as const;
/** Anciennes adresses conservées (favoris, liens). Les taux de change sont dans Achats › Taux de change. */
const LEGACY: Record<string, (typeof VIEWS)[number]> = { opportunities: "pipeline", tenders: "prospects" };

export default async function BusinessPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("business.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  if (sp.view === "fx") redirect("/purchases?view=fx");
  const view = LEGACY[sp.view ?? ""] ?? ((VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as (typeof VIEWS)[number]) : "tableau");
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const stage = (OPPORTUNITY_STAGES as readonly string[]).includes(sp.stage ?? "") ? sp.stage! : null;
  const tstatus = (TENDER_STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : null;
  const sc = await scopedFilters(sp, view === "pipeline" ? ["entity", "country", "period"] as const : view === "tableau" ? ["entity", "country"] as const : ["entity"] as const);
  const entity = sc.entity;
  const since = periodStart(sc.period ?? null, await serverToday());
  const canEdit = can(user.role, "business.edit");
  const kanban = view === "pipeline" && sp.layout !== "list";
  // Barre « Fichiers » : type de données de la vue courante (offres et tableau de bord : dépôt seul)
  const ioKind: IoKind | null = view === "pipeline" ? "opportunity" : view === "prospects" ? "tender" : view === "consultations" ? "rfq" : null;
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy, maximumFractionDigits: 0 });

  const data = await dbAsCurrentUser(async (tx) => {
    const options = await loadOptions(tx, canEdit ? ["entities", "organizations", "users", "opportunities"] : ["entities"]);
    if (view === "pipeline") {
      // Mêmes filtres pour les totaux et pour les cartes (texte, entité, pays, période) : les indicateurs décrivent ce qui est affiché
      const oFilt = (withPeriod: boolean) => tx`${tsq ? tx`o.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
        AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`} AND ${sc.country ? tx`o.country = ${sc.country}` : tx`true`}
        AND ${withPeriod && since ? tx`o.created_at >= ${since}::date` : tx`true`}`;
      const pipeline = await tx<{ currency: string; total: string; weighted: string; n: number; priced: number }[]>`
        SELECT o.currency, coalesce(sum(o.estimated_amount), 0)::text AS total, coalesce(sum(o.estimated_amount * coalesce(o.probability, 0) / 100), 0)::text AS weighted,
          count(*)::int AS n, count(o.estimated_amount)::int AS priced
        FROM opportunities o WHERE o.archived_at IS NULL AND o.stage = ANY(${OPEN_STAGES}::app.opportunity_stage[]) AND ${oFilt(true)}
        GROUP BY o.currency ORDER BY o.currency`;
      if (kanban) {
        // Kanban : toutes les opportunités ouvertes (filtres texte et entité appliqués), sans pagination
        const rows = await tx`
          SELECT o.id, o.title, o.stage::text AS stage, o.currency, o.estimated_amount::float8 AS amount, o.probability, o.next_action,
                 o.next_action_date::text AS next_date, o.go_decision, c.name AS client_name, le.code AS entity_code
          FROM opportunities o JOIN legal_entities le ON le.id = o.legal_entity_id LEFT JOIN organizations c ON c.id = o.client_org_id
          WHERE o.archived_at IS NULL AND o.stage = ANY(${OPEN_STAGES}::app.opportunity_stage[]) AND ${oFilt(true)}
          ORDER BY o.next_action_date NULLS LAST, o.updated_at DESC LIMIT ${KANBAN_MAX}`;
        // Colonne « Gagnée » et indicateurs de l'année : gains, taux de transformation (gagnées / closes), relances en retard
        const won = await tx`
          SELECT o.id, o.title, o.currency, o.estimated_amount::float8 AS amount, o.project_id, p.code AS project_code, c.name AS client_name, le.code AS entity_code
          FROM opportunities o JOIN legal_entities le ON le.id = o.legal_entity_id LEFT JOIN organizations c ON c.id = o.client_org_id LEFT JOIN projects p ON p.id = o.project_id
          WHERE o.archived_at IS NULL AND o.stage = 'gagne'
            AND EXISTS (SELECT 1 FROM opportunity_stage_history h WHERE h.opportunity_id = o.id AND h.to_stage = 'gagne' AND h.changed_at >= date_trunc('year', now()))
            AND ${oFilt(false)}
          ORDER BY o.updated_at DESC`;
        // Tuile = nombre réel de gains ; colonne limitée à WON_SHOWN cartes avec mention « N autres »
        const [stats] = await tx`
          SELECT count(*) FILTER (WHERE x.to_stage = 'gagne')::int AS won, count(*)::int AS closed,
                 (SELECT count(*)::int FROM opportunities o WHERE o.archived_at IS NULL AND o.stage = ANY(${OPEN_STAGES}::app.opportunity_stage[])
                    AND o.next_action_date < current_date AND ${oFilt(true)}) AS late
          FROM (SELECT DISTINCT ON (h.opportunity_id) h.opportunity_id, h.to_stage FROM opportunity_stage_history h JOIN opportunities o ON o.id = h.opportunity_id
                WHERE h.to_stage IN ('gagne','perdu','abandonne') AND h.changed_at >= date_trunc('year', now()) AND o.archived_at IS NULL
                  AND ${oFilt(false)}
                ORDER BY h.opportunity_id, h.changed_at DESC) x`;
        return { options, pipeline, rows, won: won.slice(0, WON_SHOWN), wonTotal: won.length, stats };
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
          AND ${sc.country ? tx`o.country = ${sc.country}` : tx`true`} AND ${since ? tx`o.created_at >= ${since}::date` : tx`true`}
        ORDER BY o.next_action_date NULLS LAST, o.deadline NULLS LAST, o.updated_at DESC
        LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
      return { options, pipeline, rows };
    }
    if (view === "consultations") {
      // Consultations fournisseurs de toutes les opportunités : envois, réponses, relances
      const rows = await tx`SELECT r.id, r.title, r.lot, r.status, r.due_date, o.id AS opp_id, o.title AS opp_title,
          (SELECT count(*)::int FROM rfq_suppliers s WHERE s.rfq_id = r.id) AS n_sup,
          (SELECT count(*)::int FROM rfq_suppliers s WHERE s.rfq_id = r.id AND s.status = 'repondu') AS n_rep,
          (SELECT count(*)::int FROM supplier_quotes q WHERE q.rfq_id = r.id) AS n_quotes
        FROM rfqs r JOIN opportunities o ON o.id = r.opportunity_id
        WHERE o.archived_at IS NULL AND ${tsq ? tx`o.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
          AND ${sp.status === "all" ? tx`true` : tx`r.status <> 'cloturee'`} AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}
        ORDER BY (r.status = 'envoyee') DESC, r.due_date NULLS LAST, r.created_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
      return { options, pipeline: [], rows };
    }
    if (view === "relances") {
      // Échéancier des réponses attendues : fournisseurs consultés sans réponse, consultations non clôturées
      const rows = await tx`SELECT s.id, s.status, s.sent_on::text AS sent_iso, s.last_reminder_on::text AS last_iso, s.reminder_count, org.name AS supplier_name,
          r.id AS rfq_id, r.title AS rfq_title, r.lot, r.due_date::text AS due_iso, o.id AS opp_id, o.title AS opp_title
        FROM rfq_suppliers s JOIN rfqs r ON r.id = s.rfq_id JOIN opportunities o ON o.id = r.opportunity_id JOIN organizations org ON org.id = s.supplier_org_id
        WHERE o.archived_at IS NULL AND r.status <> 'cloturee' AND s.status IN ('a_envoyer','envoyee','relancee') AND o.project_id IS NULL
          AND ${tsq ? tx`o.search @@ to_tsquery('simple', ${tsq})` : tx`true`} AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}
        ORDER BY r.due_date NULLS LAST, org.name LIMIT 1000`;
      return { options, pipeline: [], rows };
    }
    if (view === "offres") {
      // Offres : dernière version de chaque proposition commerciale
      const rows = await tx`SELECT pr.id, o.id AS opp_id, o.title AS opp_title, o.stage::text AS stage, o.deadline, c.name AS client_name,
          v.version_no, v.status, v.currency, v.total_price, v.total_cost, v.validated_at
        FROM proposals pr JOIN opportunities o ON o.id = pr.opportunity_id LEFT JOIN organizations c ON c.id = o.client_org_id
        LEFT JOIN LATERAL (SELECT * FROM proposal_versions x WHERE x.proposal_id = pr.id ORDER BY x.version_no DESC LIMIT 1) v ON true
        WHERE o.archived_at IS NULL AND ${tsq ? tx`o.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
          AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}
        ORDER BY (o.stage IN ('gagne','perdu','abandonne')), o.deadline NULLS LAST, pr.updated_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
      return { options, pipeline: [], rows };
    }
    if (view === "prospects") {
      const rows = await tx`
        SELECT t.*, b.name AS buyer_name, o.title AS opportunity_title FROM tenders t
        LEFT JOIN organizations b ON b.id = t.buyer_org_id LEFT JOIN opportunities o ON o.id = t.opportunity_id
        WHERE t.archived_at IS NULL
          AND ${tsq ? tx`t.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
          AND ${tstatus ? tx`t.status = ${tstatus}` : tx`t.status <> 'ecarte'`}
        ORDER BY t.deadline NULLS LAST, t.created_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
      return { options, pipeline: [], rows };
    }
    return { options, pipeline: [], rows: [] as Record<string, unknown>[] };
  });
  const list = data.rows.slice(0, PAGE_SIZE);
  const today = await serverToday();

  return (
    <>
      <PageHeader title={t("business.title")} actions={<div className="flex flex-wrap items-center gap-2">
        {ioKind ? <DataMenu kind={ioKind} {...dataAccess(user.role, ioKind)} /> : <DataMenu canImport={false} canDeposit={can(user.role, "inbox.use")} />}
        {canEdit && (
          view === "prospects" ? <CreateRecordButton kind="tender" title={t("business.newTender")} label={t("business.newTender")} options={data.options} />
            : <CreateRecordButton kind="opportunity" title={t("business.newOpportunity")} label={t("business.newOpportunity")} options={data.options} defaultOpen={sp.new === "1"} />
        )}
      </div>} />
      <ViewTabs label={t("business.title")} current={view}
        tabs={VIEWS.map((v) => ({ key: v, label: v === "tableau" ? t("businessDash.tab") : t(`business.views.${v}`), href: v === "tableau" ? "/business" : `/business?view=${v}` }))} />

      {view === "tableau" && <><ScopeNote applied={sc.applied} /><BusinessDashboard scope={{ entity: sc.entity, country: sc.country ?? null }} /></>}

      {view === "pipeline" && (
        <>
          {!kanban && data.pipeline.length > 0 && (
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
              <Link key={l} href={`/business?view=pipeline&layout=${l}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}${entity ? `&entity=${entity}` : ""}`}
                aria-current={(kanban ? "kanban" : "list") === l ? "page" : undefined}
                className={cn("rounded-md border px-3 py-1", (kanban ? "kanban" : "list") === l ? "border-accent bg-accent/10 font-medium" : "border-border hover:bg-surface-2")}>
                {t(`business.kanban.${l}`)}
              </Link>
            ))}
          </div>
          {kanban ? (
            <>
              <FilterBar action="/business" q={sp.q} persistKey="business-kanban" hidden={{ view: "pipeline" }} selects={[
                { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: data.options.entities ?? [] },
              ]} />
              <ScopeNote applied={sc.applied} />
              {(() => {
                const st = (data as { stats?: Record<string, number> }).stats;
                const won = ((data as { won?: Record<string, unknown>[] }).won ?? []);
                const tile = (label: string, value: string, sub: string, tone?: string) => (
                  <Card><p className="text-xs text-muted">{label}</p><p className={cn("mt-1 text-2xl font-semibold tabular-nums", tone)}>{value}</p><p className="mt-1 text-xs text-muted">{sub}</p></Card>
                );
                const totals = data.pipeline.map((p) => money(p.total, p.currency)).join(" · ") || "—";
                const weighted = data.pipeline.map((p) => money(p.weighted, p.currency)).join(" · ") || "—";
                const wonTotal = Number((data as { wonTotal?: number }).wonTotal ?? won.length);
                const closed = Number(st?.closed ?? 0), wonN = Number(st?.won ?? 0);
                const rate = closed > 0 ? Math.round((wonN / closed) * 100) : null;
                return (
                  <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                    {tile(t("business.kanban.kpi.total"), totals, t("business.kanban.kpi.totalSub", { count: data.pipeline.reduce((n, p) => n + Number((p as { priced?: number }).priced ?? p.n), 0) }))}
                    {tile(t("business.kanban.kpi.weighted"), weighted, t("business.kanban.kpi.weightedSub"))}
                    {tile(t("business.kanban.kpi.won", { year: today.slice(0, 4) }), String(wonTotal), rate === null ? t("business.kanban.kpi.noRate") : t("business.kanban.kpi.rate", { rate }))}
                    {tile(t("business.kanban.kpi.late"), String(st?.late ?? 0), t("business.kanban.kpi.lateSub"), (st?.late ?? 0) > 0 ? "text-danger" : undefined)}
                  </div>
                );
              })()}
              {(() => {
                const openCount = data.pipeline.reduce((n, p) => n + Number(p.n), 0);
                const wonTotal = Number((data as { wonTotal?: number }).wonTotal ?? 0);
                const notes = [
                  data.rows.length < openCount ? t("business.kanban.truncated", { shown: data.rows.length, n: openCount }) : null,
                  wonTotal > WON_SHOWN ? t("business.kanban.wonTruncated", { shown: WON_SHOWN, n: wonTotal }) : null,
                ].filter(Boolean);
                return notes.length ? <p role="status" className="mb-2 text-xs text-warn">{notes.join(" · ")}</p> : null;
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
          <FilterBar action="/business" q={sp.q} persistKey="business" hidden={{ view: "pipeline", layout: "list" }} selects={[
            { name: "stage", label: t("fields.stage"), value: stage ?? "", options: OPPORTUNITY_STAGES.map((s) => ({ value: s, label: t(`enums.opportunityStage.${s}`) })) },
            { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: data.options.entities ?? [] },
          ]} />
          <ScopeNote applied={sc.applied} />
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
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/business" params={{ view: "pipeline", layout: "list", q: sp.q, stage: stage ?? undefined, entity: entity ?? undefined }} />
          </>)}
        </>
      )}

      {view === "prospects" && (
        <>
          <FilterBar action="/business" q={sp.q} persistKey="tenders" hidden={{ view: "prospects" }} selects={[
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
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/business" params={{ view: "prospects", q: sp.q, status: tstatus ?? undefined }} />
        </>
      )}

      {view === "consultations" && (
        <>
          <FilterBar action="/business" q={sp.q} persistKey="business-consultations" hidden={{ view: "consultations" }} selects={[
            { name: "status", label: t("fields.status"), value: sp.status === "all" ? "all" : "", options: [{ value: "all", label: t("business.consultationsAll") }] },
            { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: data.options.entities ?? [] },
          ]} />
          <ScopeNote applied={sc.applied} />
          {list.length === 0 ? <EmptyState title={t("business.consultationsEmpty")} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "title", header: t("fields.title"), render: (r) => (
                <Link href={`/business/opportunities/${r.opp_id}?tab=consultation`} className="font-medium hover:underline">{String(r.title)}{r.lot ? ` · ${r.lot}` : ""}
                  <span className="block text-xs font-normal text-muted">{String(r.opp_title)}</span></Link>) },
              { key: "status", header: t("fields.status"), render: (r) => <StatusBadge kind="rfqStatus" value={String(r.status)} /> },
              { key: "due", header: t("fields.due_date"), className: "whitespace-nowrap", render: (r) => <span className={r.status === "envoyee" && r.due_date && isoDay(r.due_date) < today ? "text-danger" : undefined}>{d(r.due_date)}</span> },
              { key: "rep", header: t("business.consultationReplies"), className: "text-right whitespace-nowrap", render: (r) => `${r.n_rep} / ${r.n_sup}` },
              { key: "quotes", header: t("business.consultationQuotes"), hideOnMobile: true, className: "text-right", render: (r) => Number(r.n_quotes) > 0
                ? <Link href={`/purchases?view=comparateur&opp=${r.opp_id}`} className="text-accent hover:underline">{String(r.n_quotes)}</Link> : "0" },
            ]} />
          )}
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/business" params={{ view: "consultations", q: sp.q, status: sp.status === "all" ? "all" : undefined, entity: entity ?? undefined }} />
        </>
      )}

      {view === "relances" && (() => {
        const ORDER = { en_retard: 0, a_relancer: 1, non_envoyee: 2, en_attente: 3 } as const;
        type FRow = Record<string, unknown> & { f: ReturnType<typeof followUp> };
        const rows = (data.rows as Record<string, unknown>[]).map((r): FRow => ({ ...r, f: followUp({ status: String(r.status), sent_on: (r.sent_iso as string | null) ?? null, last_reminder_on: (r.last_iso as string | null) ?? null, due_date: (r.due_iso as string | null) ?? null }, today) }))
          .sort((a, b) => ORDER[a.f.state] - ORDER[b.f.state] || String(a.f.next ?? "9").localeCompare(String(b.f.next ?? "9")));
        const count = (k: keyof typeof ORDER) => rows.filter((r) => r.f.state === k).length;
        return (
          <>
            <FilterBar action="/business" q={sp.q} persistKey="business-relances" hidden={{ view: "relances" }} selects={[
              { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: data.options.entities ?? [] },
            ]} />
            <ScopeNote applied={sc.applied} />
            <p className="mb-3 flex flex-wrap gap-2 text-sm" id="relances-synthese">
              {(["en_retard", "a_relancer", "non_envoyee", "en_attente"] as const).map((k) => <Badge key={k} tone={k === "en_retard" ? "danger" : k === "a_relancer" ? "warn" : "neutral"}>
                {t(`business.followUp.state.${k}`)} : {count(k)}</Badge>)}
              <span className="text-xs text-muted">{t("business.followUp.rule", { n: REMINDER_DAYS })}</span>
            </p>
            {rows.length === 0 ? <EmptyState title={t("business.followUp.empty")} /> : (
              <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
                { key: "sup", header: t("fields.supplier_org_id"), render: (r) => <span className="font-medium">{String(r.supplier_name)}</span> },
                { key: "rfq", header: t("business.followUp.consultation"), render: (r) => <Link href={`/business/opportunities/${r.opp_id}?tab=consultation`} className="hover:underline">
                  {String(r.rfq_title)}{r.lot ? ` · ${r.lot}` : ""}<span className="block text-xs text-muted">{String(r.opp_title)}</span></Link> },
                { key: "due", header: t("fields.due_date"), className: "whitespace-nowrap", render: (r) => d(r.due_iso) },
                { key: "sent", header: t("fields.sent_on"), hideOnMobile: true, render: (r) => <>{d(r.sent_iso)}{Number(r.reminder_count) > 0 ? <span className="block text-xs text-muted">{t("business.reminders", { count: Number(r.reminder_count) })} · {d(r.last_iso)}</span> : null}</> },
                { key: "next", header: t("business.followUp.next"), render: (r) => <span data-follow={r.f.state} className={r.f.state === "en_retard" ? "text-danger" : r.f.state === "a_relancer" ? "text-warn" : undefined}>
                  {t(`business.followUp.state.${r.f.state}`)}{r.f.next ? ` · ${d(r.f.next)}` : ""}</span> },
                ...(canEdit ? [{ key: "act", header: "", render: (r: FRow) => <SupplierSteps id={String(r.id)} status={String(r.status)} /> }] : []),
              ]} />
            )}
          </>
        );
      })()}

      {view === "offres" && (
        <>
          <FilterBar action="/business" q={sp.q} persistKey="business-offres" hidden={{ view: "offres" }} selects={[
            { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: data.options.entities ?? [] },
          ]} />
          <ScopeNote applied={sc.applied} />
          {list.length === 0 ? <EmptyState title={t("business.offersEmpty")} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "title", header: t("fields.title"), render: (r) => (
                <Link href={`/business/opportunities/${r.opp_id}?tab=offre`} className="font-medium hover:underline">{String(r.opp_title)}
                  <span className="block text-xs font-normal text-muted">{String(r.client_name ?? "—")}</span></Link>) },
              { key: "stage", header: t("fields.stage"), render: (r) => <StatusBadge kind="opportunityStage" value={String(r.stage)} /> },
              { key: "v", header: t("business.offerVersion"), render: (r) => r.version_no ? <>V{String(r.version_no)} · {t(`enums.proposalStatus.${r.status}`)}</> : "—" },
              { key: "price", header: t("fields.total"), className: "text-right whitespace-nowrap", render: (r) => r.total_price ? money(r.total_price, String(r.currency)) : "—" },
              { key: "margin", header: t("business.offerMargin"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: (r) => r.total_price && r.total_cost && Number(r.total_price) > 0
                ? `${fmt.number(((Number(r.total_price) - Number(r.total_cost)) / Number(r.total_price)) * 100, { maximumFractionDigits: 1 })} %` : "—" },
              { key: "deadline", header: t("fields.deadline"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => d(r.deadline) },
            ]} />
          )}
          <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} basePath="/business" params={{ view: "offres", q: sp.q, entity: entity ?? undefined }} />
        </>
      )}
    </>
  );
}
