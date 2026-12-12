import Link from "next/link";
import { ScopeNote } from "@/components/shell/scope-bar";
import { scopedFilters } from "@/lib/scope";
import { redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { FilterBar } from "@/components/list/filter-bar";
import { PurchasesGrid, type GridLine } from "@/components/finance/purchases-grid";
import { CostComparator, type ComparatorQuote } from "@/components/purchases/cost-comparator";
import { Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { ViewTabs } from "@/components/ui/view-tabs";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess, type IoKind } from "@/lib/data-io/engine";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton } from "@/components/records/record-panel";
import { cn, isoDay } from "@/lib/utils";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { lineNet } from "@/lib/domain/comparison";
import { D, Decimal, findRate } from "@/lib/domain/money";
import { loadOptions } from "@/lib/queries/options";
import { loadComparisonData } from "@/lib/queries/business";
import { PURCHASE_GRID_STATUSES, loadPurchaseLines, parseGridFilters } from "@/lib/queries/purchases";
import { PurchasesDashboard } from "./dashboard";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("purchases");
type SP = { q?: string; status?: string; project?: string; entity?: string; view?: string; opp?: string; ccy?: string };
const VIEWS = ["comparateur", "commandes", "fournisseurs", "fx"] as const;
type View = (typeof VIEWS)[number];

/**
 * Achats (module indépendant) : comparateur de devis (coûts rendus modifiables), commandes (tableau éditable type Excel), fournisseurs.
 * Les factures fournisseurs, leur paiement et la TVA restent dans Finances › Facturation (une seule saisie, un seul écran).
 */
/** Comparateur 4 dimensions (2026-12-11) : données techniques, commerciales et cycle de vie d'un devis. */
function quoteDimensions(q: Record<string, unknown>, qLines: Record<string, unknown>[]) {
  const main = qLines.filter((l) => !l.is_option && !l.is_accessory);
  const gross = main.reduce((s, l) => s.plus(D(String(l.quantity)).mul(String(l.unit_price))), D(0));
  const net = main.reduce((s, l) => s.plus(lineNet(l as never)), D(0));
  const uniq = (xs: unknown[]) => [...new Set(xs.filter((x): x is string => typeof x === "string" && x.trim() !== ""))];
  const optNum = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    brandModels: uniq(main.map((l) => [l.brand, l.model].filter(Boolean).join(" ") || null)).slice(0, 6),
    references: uniq(main.map((l) => l.reference)).slice(0, 8),
    conformity: (q.conformity as string | null) ?? null, conformityNotes: (q.conformity_notes as string | null) ?? null, performance: (q.performance_notes as string | null) ?? null,
    discountPct: gross.gt(0) ? gross.minus(net).div(gross).mul(100).toNumber() : null,
    quantity: main.reduce((s, l) => s.plus(String(l.quantity)), D(0)).toNumber(), lineCount: main.length,
    accessories: qLines.filter((l) => l.is_accessory).reduce((s, l) => s.plus(lineNet(l as never)), D(0)).toNumber(),
    paymentTerms: (q.payment_terms as string | null) ?? null, afterSales: (q.after_sales as string | null) ?? null,
    consumablesAnnual: optNum(q.consumables_annual), maintenanceAnnual: optNum(q.maintenance_annual),
  };
}

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("purchases.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  // Mêmes dimensions que le tableau de bord Achats (entité, pays, projet) + période
  const sc = await scopedFilters(sp, ["entity", "country", "project", "period"] as const);
  const f = { ...parseGridFilters({ ...sp, periode: sc.period ?? undefined }), entity: sc.entity, project: sc.project, country: sc.country };
  const canEdit = can(user.role, "purchases.edit");
  if (sp.view === "factures") redirect("/finance?view=fournisseurs");
  const view: View | "tableau" = sp.view === "lignes" ? "commandes" : (VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as View) : "tableau";
  const tabs = [{ key: "tableau", label: t("purchasesDash.tab"), href: "/purchases" },
    ...VIEWS.map((v) => ({ key: v, label: t(`purchases.views.${v}`), href: `/purchases?view=${v}` }))];
  // Tableau de bord (vue par défaut) : données propres, chargées par le composant
  // Barre « Fichiers » : type de données de la vue courante
  const ioKind: IoKind | null = view === "comparateur" ? "supplierQuote" : view === "commandes" ? "purchaseOrder" : view === "fournisseurs" ? "organization" : view === "fx" ? "fxRate" : null;
  if (view === "tableau") {
    const dsc = await scopedFilters(sp, ["entity", "country", "project"] as const);
    return (
      <>
        <PageHeader title={t("purchases.title")} description={t("purchases.description")} />
        <ViewTabs label={t("purchases.title")} current={view} tabs={tabs} />
        <ScopeNote applied={dsc.applied} />
        <PurchasesDashboard role={user.role} scope={{ entity: dsc.entity, country: dsc.country, project: dsc.project }} />
      </>
    );
  }
  const opp = sp.opp && /^[0-9a-f-]{36}$/.test(sp.opp) ? sp.opp : null;
  const today = await serverToday();
  const like = f.q ? `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const data = await dbAsCurrentUser(async (tx) => {
    const options = await loadOptions(tx, ["entities"]);
    // Tous les projets actifs (plus de coupure à 300 : un projet doit toujours pouvoir être choisi)
    const projects = view === "commandes" ? await tx`SELECT id, code FROM projects WHERE archived_at IS NULL AND status NOT IN ('annule') ORDER BY code` : [];
    const rows = view === "commandes" ? await loadPurchaseLines(tx, f) : [];
    // Tuiles : même périmètre que la liste affichée (entité, projet ; projets archivés exclus)
    const poScope = tx`po.project_id IN (SELECT p.id FROM projects p WHERE p.archived_at IS NULL
      AND ${f.entity ? tx`p.legal_entity_id = ${f.entity}` : tx`true`} AND ${f.project ? tx`p.id = ${f.project}` : tx`true`}
      AND ${f.country ? tx`p.country = ${f.country}` : tx`true`})`;
    const kpi = (await tx`SELECT
        (SELECT count(*)::int FROM purchase_orders po WHERE po.status = 'demande' AND ${poScope}) AS to_approve,
        (SELECT count(*)::int FROM purchase_orders po WHERE po.status IN ('approuvee','envoyee','recue_partielle') AND ${poScope}) AS open_orders,
        (SELECT json_build_object('base', base_currency, 'quote', quote_currency, 'rate', rate::float8, 'date', rate_date::text) FROM fx_rates
           WHERE (base_currency, quote_currency) IN (('EUR','DJF'), ('DJF','EUR')) ORDER BY rate_date DESC, created_at DESC LIMIT 1) AS fx`)[0]!;
    // Comparateur : consultations ayant reçu des devis (droits Business), puis devis de la consultation choisie
    const consultations = view === "comparateur" ? await tx`SELECT o.id, o.title, o.currency, count(q.id)::int AS n, max(q.quote_date)::text AS last_quote
        FROM opportunities o JOIN supplier_quotes q ON q.opportunity_id = o.id WHERE o.archived_at IS NULL
          AND ${like ? tx`o.title ILIKE ${like}` : tx`true`}
        GROUP BY o.id ORDER BY (o.stage IN ('gagne','perdu','abandonne')), max(q.created_at) DESC LIMIT 100` : [];
    const current = view === "comparateur" ? (consultations.find((c) => c.id === opp) ?? consultations[0]) : undefined;
    const cmp = current ? await loadComparisonData(tx, String(current.id)) : null;
    const costs = current ? await tx`SELECT id, acquisition_amount::float8 AS acquisition, transport_amount::float8 AS transport, options_amount::float8 AS options, customs_amount::float8 AS customs,
        insurance_amount::float8 AS insurance, destination_amount::float8 AS destination
        FROM supplier_quotes WHERE opportunity_id = ${String(current.id)}` : [];
    // Fournisseurs : commandes et devis par fournisseur (montants par devise, jamais additionnés entre devises)
    const suppliers = view === "fournisseurs" ? await tx`SELECT o.id, o.name, o.country,
          (SELECT count(*)::int FROM purchase_orders po WHERE po.supplier_org_id = o.id AND po.status NOT IN ('annulee')) AS n_orders,
          (SELECT count(*)::int FROM purchase_orders po WHERE po.supplier_org_id = o.id AND po.status IN ('approuvee','envoyee','recue_partielle')) AS n_open,
          (SELECT json_agg(json_build_object('currency', x.currency, 'amount', x.amount)) FROM (SELECT po.currency, sum(l.quantity * l.unit_price)::float8 AS amount
             FROM purchase_orders po JOIN po_lines l ON l.po_id = po.id WHERE po.supplier_org_id = o.id AND po.status NOT IN ('annulee','demande') GROUP BY po.currency) x) AS ordered,
          (SELECT count(*)::int FROM supplier_quotes q WHERE q.supplier_org_id = o.id) AS n_quotes,
          (SELECT max(po.ordered_on)::text FROM purchase_orders po WHERE po.supplier_org_id = o.id) AS last_order
        FROM organizations o WHERE o.archived_at IS NULL
          AND (o.kinds && ARRAY['fournisseur','fabricant'] OR EXISTS (SELECT 1 FROM purchase_orders po WHERE po.supplier_org_id = o.id))
          AND ${like ? tx`o.name ILIKE ${like}` : tx`true`}
        ORDER BY o.name LIMIT 500` : [];
    // Taux de change : un seul endroit pour toute l'application (comparatifs, commandes, factures)
    const fx = view === "fx" ? await tx`SELECT * FROM fx_rates ORDER BY rate_date DESC, base_currency, quote_currency LIMIT 200` : [];
    return { options, projects, rows, kpi, consultations, current, cmp, costs, suppliers, fx };
  });
  const lines: GridLine[] = data.rows.map((r) => ({
    id: String(r.id), poId: String(r.po_id), projectId: String(r.project_id), projectCode: String(r.project_code), entity: String(r.entity_code),
    reference: String(r.reference), status: String(r.status), supplier: String(r.supplier), currency: String(r.currency), lineNo: Number(r.line_no),
    designation: String(r.designation), quantity: String(r.quantity), unit: (r.unit as string) ?? null, unitPrice: String(r.unit_price), taxPct: String(r.tax_pct),
    amountHt: String(r.amount_ht), receivedQty: String(r.received_qty),
  }));
  const totals = new Map<string, Decimal>();
  for (const l of lines) totals.set(l.currency, (totals.get(l.currency) ?? D(0)).plus(l.amountHt));
  const editableCount = lines.filter((l) => l.status === "demande").length;
  const target = (sp.ccy && /^[A-Z]{3}$/.test(sp.ccy) ? sp.ccy : null) ?? (data.current ? String(data.current.currency) : "EUR");
  const quotes: ComparatorQuote[] = data.cmp ? data.cmp.quotes.map((q) => {
    const qLines = data.cmp!.lines.filter((l) => l.quote_id === q.id);
    const sum = (opt: boolean) => qLines.filter((l) => Boolean(l.is_option) === opt).reduce((s, l) => s.plus(lineNet(l)), D(0)).toNumber();
    const c = data.costs.find((x) => x.id === q.id);
    const rate = q.currency === target ? 1 : findRate(data.cmp!.rates, String(q.currency), target, today)?.rate.toNumber() ?? null;
    return {
      id: String(q.id), supplier: String(q.supplier_name), currency: String(q.currency), rate,
      linesAcquisition: sum(false), optionsProposed: sum(true),
      acquisition: c?.acquisition === null || c?.acquisition === undefined ? null : Number(c.acquisition), transport: Number(c?.transport ?? 0), options: Number(c?.options ?? 0),
      leadTime: (q.lead_time_days as number | null) ?? null, warranty: (q.warranty_months as number | null) ?? null, incoterm: (q.incoterm as string | null) ?? null,
      transportIncluded: Boolean(q.transport_included), trainingIncluded: Boolean(q.training_included),
      customs: Number(c?.customs ?? 0), customsIncluded: Boolean(q.customs_included),
      insurance: Number(c?.insurance ?? 0), destination: Number(c?.destination ?? 0),
      ...quoteDimensions(q, qLines),
    };
  }) : [];
  const currencies = [...new Set([target, ...quotes.map((q) => q.currency)])];
  const qs = new URLSearchParams(Object.entries({ q: f.q, status: f.status, project: f.project, entity: f.entity, periode: sc.period }).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <>
      <PageHeader title={t("purchases.title")} description={t("purchases.description")}
        actions={ioKind && <DataMenu kind={ioKind} {...dataAccess(user.role, ioKind)}
          extra={view === "commandes" ? [{ href: `/purchases/export${qs ? `?${qs}` : ""}`, label: t("purchases.export") }] : undefined} />} />
      {(() => {
        const k = data.kpi as { to_approve: number; open_orders: number; fx: { base: string; quote: string; rate: number; date: string } | null };
        const eurDjf = k.fx ? (k.fx.base === "EUR" ? k.fx.rate : 1 / k.fx.rate) : null;
        const tile = (label: string, value: string, sub: React.ReactNode, tone?: string) => (
          <Card><p className="text-xs text-muted">{label}</p><p className={cn("mt-1 text-2xl font-semibold tabular-nums", tone)}>{value}</p><div className="mt-1 text-xs text-muted">{sub}</div></Card>
        );
        return (
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {tile(t("purchases.kpi.toApprove"), String(k.to_approve), t("purchases.kpi.toApproveSub"), k.to_approve > 0 ? "text-warn" : undefined)}
            {tile(t("purchases.kpi.openOrders"), String(k.open_orders), <Link href="/finance?view=fournisseurs" className="text-accent underline">{t("purchases.kpi.invoicesLink")}</Link>)}
            {tile(t("purchases.kpi.fx"), eurDjf ? fmt.number(eurDjf, { maximumFractionDigits: 3 }) : "—",
              k.fx ? t("purchases.kpi.fxSub", { date: fmt.dateTime(new Date(`${k.fx.date}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) })
                : <Link href="/purchases?view=fx" className="text-accent underline">{t("purchases.kpi.fxMissing")}</Link>, k.fx && k.fx.date < today ? "text-warn" : undefined)}
          </div>
        );
      })()}
      <ViewTabs label={t("purchases.title")} current={view} tabs={tabs} />

      {view === "comparateur" && (
        <>
          <FilterBar action="/purchases" q={sp.q} persistKey="purchases-comparateur" hidden={{ view }} />
          {data.consultations.length === 0 ? <EmptyState title={t("purchases.compare.empty")} /> : (
            <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
              <nav aria-label={t("purchases.compare.consultations")} className="space-y-1">
                {data.consultations.map((c) => (
                  <Link key={String(c.id)} href={`/purchases?view=comparateur&opp=${c.id}`} aria-current={data.current?.id === c.id ? "page" : undefined}
                    className={cn("block rounded-md border px-3 py-2 text-sm", data.current?.id === c.id ? "border-accent bg-accent/10" : "border-border hover:bg-surface-2")}>
                    <span className="font-medium">{String(c.title)}</span>
                    <span className="block text-xs text-muted">{t("purchases.compare.quotes", { n: Number(c.n) })}</span>
                  </Link>
                ))}
              </nav>
              <div className="min-w-0 space-y-3">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <form method="get" className="flex items-end gap-2 text-sm">
                    <input type="hidden" name="view" value="comparateur" />
                    <input type="hidden" name="opp" value={String(data.current!.id)} />
                    <label className="space-y-0.5"><span className="block text-xs text-muted">{t("purchases.compare.target")}</span>
                      <select name="ccy" defaultValue={target} className="h-9 rounded-md border border-border bg-surface px-2">
                        {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select></label>
                    <button type="submit" className="h-9 rounded-md border border-border bg-surface px-3 hover:bg-surface-2">{t("common.apply")}</button>
                  </form>
                  <Link href={`/business/opportunities/${data.current!.id}?tab=comparatif`} className="text-sm text-accent hover:underline">{t("purchases.compare.detail")}</Link>
                </div>
                {quotes.length === 0 ? <EmptyState title={t("purchases.compare.empty")} /> : <CostComparator quotes={quotes} target={target} canEdit={can(user.role, "business.edit")} />}
                <p className="text-xs text-muted">{t("purchases.compare.help")}</p>
              </div>
            </div>
          )}
        </>
      )}

      {view === "fx" && (
        <>
          {can(user.role, "business.edit") || can(user.role, "finance.edit") ? <div className="mb-3 flex justify-end"><CreateRecordButton kind="fxRate" title={t("business.fx.new")} label={t("business.fx.new")} /></div> : null}
          {data.fx.length === 0 ? <EmptyState title={t("business.fx.empty")} /> : (
            <DataTable rows={data.fx} rowKey={(x) => String(x.id)} columns={[
              { key: "date", header: t("fields.rate_date"), className: "whitespace-nowrap", render: (x) => fmt.dateTime(new Date(`${isoDay(x.rate_date)}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) },
              { key: "pair", header: `${t("fields.base_currency")} → ${t("fields.quote_currency")}`, className: "font-mono", render: (x) => `1 ${x.base_currency} = ${Number(x.rate)} ${x.quote_currency}` },
              { key: "src", header: t("fields.source"), render: (x) => String(x.source) },
            ]} />
          )}
        </>
      )}

      {view === "fournisseurs" && (
        <>
          <FilterBar action="/purchases" q={sp.q} persistKey="purchases-fournisseurs" hidden={{ view }} />
          {data.suppliers.length === 0 ? <EmptyState title={t("purchases.suppliers.empty")} /> : (
            <DataTable rows={data.suppliers} rowKey={(r) => String(r.id)} columns={[
              { key: "name", header: t("purchases.grid.col.supplier"), render: (r) => <span className="font-medium">{String(r.name)}
                {r.country ? <span className="block text-xs font-normal text-muted">{String(r.country)}</span> : null}</span> },
              { key: "orders", header: t("purchases.suppliers.orders"), className: "text-right", render: (r) => <Link href={`/purchases?view=commandes&q=${encodeURIComponent(String(r.name))}`} className="text-accent hover:underline">{String(r.n_orders)}</Link> },
              { key: "open", header: t("purchases.suppliers.open"), className: "text-right", hideOnMobile: true, render: (r) => String(r.n_open) },
              { key: "amount", header: t("purchases.suppliers.ordered"), className: "text-right whitespace-nowrap", render: (r) => ((r.ordered as { currency: string; amount: number }[] | null) ?? [])
                .map((x) => fmt.number(x.amount, { style: "currency", currency: x.currency, maximumFractionDigits: 0 })).join(" · ") || "—" },
              { key: "quotes", header: t("purchases.suppliers.quotes"), className: "text-right", hideOnMobile: true, render: (r) => String(r.n_quotes) },
              { key: "last", header: t("purchases.suppliers.last"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => r.last_order ? fmt.dateTime(new Date(`${r.last_order}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) : "—" },
            ]} />
          )}
        </>
      )}

      {view === "commandes" && (
        <>
          <FilterBar action="/purchases" q={sp.q} persistKey="purchases-lignes" hidden={{ view }} selects={[
            { name: "status", label: t("fields.status"), value: f.status ?? "", options: PURCHASE_GRID_STATUSES.map((s) => ({ value: s, label: t(`enums.poStatus.${s}`) })) },
            { name: "project", label: t("fields.project_id"), value: f.project ?? "", options: data.projects.map((p) => ({ value: String(p.id), label: String(p.code) })) },
            { name: "entity", label: t("fields.legal_entity_id"), value: f.entity ?? "", options: data.options.entities ?? [] },
          ]} />
          <ScopeNote applied={sc.applied} />
          {totals.size > 0 && (
            <Card className="mb-4">
              <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
                {[...totals].map(([ccy, amt]) => (
                  <div key={ccy}><dt className="text-xs text-muted">{t("purchases.totalHt", { currency: ccy })}</dt>
                    <dd className="font-semibold">{fmt.number(amt.toNumber(), { style: "currency", currency: ccy })}</dd></div>
                ))}
                <div><dt className="text-xs text-muted">{t("purchases.lines")}</dt><dd className="font-semibold">{lines.length}</dd></div>
                {canEdit && <div><dt className="text-xs text-muted">{t("purchases.editable")}</dt><dd className="font-semibold">{editableCount}</dd></div>}
              </dl>
            </Card>
          )}
          {canEdit && editableCount > 0 && <p className="mb-2 text-xs text-muted">{t("purchases.grid.help")}</p>}
          {lines.length === 0 ? <EmptyState title={t("purchases.empty")} /> : <PurchasesGrid lines={lines} canEdit={canEdit} />}
          {lines.length >= 500 && <p className="mt-2 text-xs text-muted">{t("purchases.limited")}</p>}
          <p className="mt-3 text-xs text-muted">{t("purchases.newHint")} <Link href="/projects" className="text-accent underline">{t("projects.title")}</Link></p>
        </>
      )}
    </>
  );
}
