import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { CreateRecordButton } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Badge, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { OPEN_STAGES } from "@/lib/domain/business";
import { OPP_STAGES } from "@/lib/domain/enums";
import { loadOptions } from "@/lib/queries/options";
import { toPrefixQuery } from "@/lib/queries/search";
import { cn } from "@/lib/utils";

export const metadata = { title: "Business" };
type SP = { q?: string; stage?: string; entity?: string; mine?: string; page?: string; new?: string };

export default async function BusinessPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("business.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const stage = (OPP_STAGES as readonly string[]).includes(sp.stage ?? "") || sp.stage === "closed" ? sp.stage! : null;
  const entity = sp.entity && /^[0-9a-f-]{36}$/.test(sp.entity) ? sp.entity : null;
  const mine = sp.mine === "1";
  const canEdit = can(user.role, "business.edit");

  const { rows, options, pipeline } = await dbAsCurrentUser(async (tx) => ({
    options: await loadOptions(tx, canEdit ? ["entities", "organizations", "users"] : ["entities"]),
    // Pipeline : nombre et montants par devise (aucune addition de devises différentes)
    pipeline: await tx`SELECT stage::text, currency, count(*)::int AS n, coalesce(sum(estimated_amount), 0)::text AS amount,
                              coalesce(sum(estimated_amount * coalesce(probability, 0) / 100), 0)::numeric(18,2)::text AS weighted
                       FROM opportunities WHERE archived_at IS NULL AND stage NOT IN ('gagne','perdu','abandonne')
                         AND ${entity ? tx`legal_entity_id = ${entity}` : tx`true`}
                       GROUP BY stage, currency`,
    rows: await tx`
      SELECT o.id, o.code, o.title, o.stage::text, o.country, o.currency, o.estimated_amount::text, o.probability,
             o.next_action, o.next_action_date::text, o.converted_project_id, c.name AS client_name, le.code AS entity_code,
             u.full_name AS owner_name, t.deadline_date::text AS deadline
      FROM opportunities o
      JOIN legal_entities le ON le.id = o.legal_entity_id
      LEFT JOIN organizations c ON c.id = o.client_org_id
      LEFT JOIN users u ON u.id = o.owner_id
      LEFT JOIN tenders t ON t.opportunity_id = o.id
      WHERE o.archived_at IS NULL
        AND ${tsq ? tx`o.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
        AND ${stage === "closed" ? tx`o.stage IN ('gagne','perdu','abandonne')` : stage ? tx`o.stage = ${stage}` : tx`o.stage NOT IN ('gagne','perdu','abandonne')`}
        AND ${entity ? tx`o.legal_entity_id = ${entity}` : tx`true`}
        AND ${mine ? tx`o.owner_id = ${user.userId}` : tx`true`}
      ORDER BY o.next_action_date NULLS LAST, o.updated_at DESC
      LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`,
  }));
  const list = rows.slice(0, PAGE_SIZE);
  const today = new Date().toISOString().slice(0, 10);
  const money = (v: string | null, cur: string) => (v === null ? "—" : fmt.number(Number(v), { style: "currency", currency: cur, maximumFractionDigits: 0 }));
  const byStage = new Map<string, { n: number; amounts: { currency: string; amount: string; weighted: string }[] }>();
  for (const p of pipeline) {
    const e = byStage.get(p.stage) ?? { n: 0, amounts: [] };
    e.n += p.n;
    if (Number(p.amount) > 0) e.amounts.push({ currency: p.currency, amount: p.amount, weighted: p.weighted });
    byStage.set(p.stage, e);
  }

  return (
    <>
      <PageHeader title={t("business.title")} description={t("business.subtitle")}
        actions={canEdit && <CreateRecordButton kind="opportunity" title={t("business.new")} label={t("business.new")} options={options}
          context={{}} defaultOpen={sp.new === "1"} />} />

      <nav aria-label={t("business.pipeline")} className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
        {OPEN_STAGES.map((s) => {
          const e = byStage.get(s);
          return (
            <Link key={s} href={`/business?stage=${s}${entity ? `&entity=${entity}` : ""}`} aria-current={stage === s ? "page" : undefined}
              className={cn("rounded-lg border bg-surface p-2.5 hover:bg-surface-2", stage === s ? "border-accent" : "border-border")}>
              <p className="truncate text-xs text-muted">{t(`enums.oppStage.${s}`)}</p>
              <p className="text-lg font-semibold">{e?.n ?? 0}</p>
              {e?.amounts.map((a) => (
                <p key={a.currency} className="truncate text-xs text-muted" title={t("business.weighted", { amount: money(a.weighted, a.currency) })}>
                  {money(a.amount, a.currency)}
                </p>
              ))}
            </Link>
          );
        })}
      </nav>

      <FilterBar action="/business" q={sp.q} persistKey="business" selects={[
        { name: "stage", label: t("fields.stage"), value: stage ?? "", options: [
          ...OPP_STAGES.map((s) => ({ value: s, label: t(`enums.oppStage.${s}`) })), { value: "closed", label: t("business.closed") }] },
        { name: "entity", label: t("fields.legal_entity_id"), value: entity ?? "", options: options.entities ?? [] },
        { name: "mine", label: t("business.owner"), value: mine ? "1" : "", options: [{ value: "1", label: t("business.mine") }] },
      ]} />

      {list.length === 0 ? (
        <EmptyState title={sp.q || stage || entity || mine ? t("resources.emptyFiltered") : t("business.empty")}>
          {!sp.q && !stage && !entity && !mine && t("business.emptyHint")}
        </EmptyState>
      ) : (
        <DataTable rows={list} rowKey={(r) => r.id} columns={[
          { key: "code", header: t("fields.code"), className: "whitespace-nowrap font-mono text-xs", render: (r) => <Link href={`/business/${r.id}`} className="text-accent hover:underline">{r.code}</Link> },
          { key: "title", header: t("fields.title"), render: (r) => (
            <Link href={`/business/${r.id}`} className="font-medium hover:underline">{r.title}
              <span className="block text-xs font-normal text-muted">{[r.client_name, r.entity_code, r.country].filter(Boolean).join(" · ")}</span>
            </Link>) },
          { key: "stage", header: t("fields.stage"), render: (r) => (
            <span className="flex flex-wrap items-center gap-1"><StatusBadge kind="oppStage" value={r.stage} />
              {r.converted_project_id && <Badge tone="ok">{t("business.converted")}</Badge>}</span>) },
          { key: "amount", header: t("fields.estimated_amount"), hideOnMobile: true, className: "whitespace-nowrap text-right",
            render: (r) => <>{money(r.estimated_amount, r.currency)}{r.probability !== null && <span className="block text-xs text-muted">{r.probability} %</span>}</> },
          { key: "next", header: t("fields.next_action"), hideOnMobile: true, render: (r) => r.next_action ? (
            <span className={cn(r.next_action_date && r.next_action_date < today && "text-danger")}>{r.next_action}
              {r.next_action_date && <span className="block text-xs">{fmt.dateTime(new Date(r.next_action_date), { dateStyle: "short" })}</span>}</span>
          ) : <span className="text-muted">{t("business.noNextAction")}</span> },
          { key: "deadline", header: t("business.deadline"), hideOnMobile: true, className: "whitespace-nowrap",
            render: (r) => r.deadline ? <span className={cn(r.deadline < today && "text-muted line-through")}>{fmt.dateTime(new Date(r.deadline), { dateStyle: "short" })}</span> : "—" },
          { key: "owner", header: t("business.owner"), hideOnMobile: true, render: (r) => r.owner_name ?? "—" },
        ]} />
      )}
      <Pagination page={page} hasMore={rows.length > PAGE_SIZE} basePath="/business"
        params={{ q: sp.q, stage: stage ?? undefined, entity: entity ?? undefined, mine: mine ? "1" : undefined }} />
    </>
  );
}
