import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { FilterBar } from "@/components/list/filter-bar";
import { PurchasesGrid, type GridLine } from "@/components/finance/purchases-grid";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { DataTable } from "@/components/list/data-table";
import { vatIsLate, type VatRecoveryStatus } from "@/lib/domain/finance";
import { cn } from "@/lib/utils";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { D, Decimal } from "@/lib/domain/money";
import { loadOptions } from "@/lib/queries/options";
import { PURCHASE_GRID_STATUSES, loadPurchaseLines, parseGridFilters } from "@/lib/queries/purchases";

export const metadata = { title: "Achats" };
type SP = { q?: string; status?: string; project?: string; entity?: string; view?: string };

/** Achats (vue acheteur) : toutes les lignes de commande dans un tableau éditable au clavier, totaux par devise, export Excel. */
export default async function PurchasesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("purchases.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const f = parseGridFilters(sp);
  const canEdit = can(user.role, "purchases.edit");
  const view = sp.view === "factures" ? "factures" : "lignes";
  const today = new Date().toISOString().slice(0, 10);
  const like = f.q ? `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const data = await dbAsCurrentUser(async (tx) => ({
    options: await loadOptions(tx, ["entities"]),
    projects: await tx`SELECT id, code FROM projects WHERE archived_at IS NULL AND status NOT IN ('annule') ORDER BY code LIMIT 300`,
    rows: view === "lignes" ? await loadPurchaseLines(tx, f) : [],
    // Factures fournisseur (RLS : finances du projet) avec paiement et suivi de la TVA récupérable
    invoices: view === "factures" ? await tx`SELECT i.id, i.number, i.issue_date::text AS issue_date, i.due_date::text AS due_date, i.currency, i.status,
        i.amount_ht::text AS ht, i.tax_amount::text AS tva, i.amount_ttc::text AS ttc, o.name AS supplier, p.code AS project_code, p.id AS project_id,
        (i.amount_ttc - coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0))::text AS open,
        coalesce(v.status, CASE WHEN i.tax_amount > 0 AND i.status = 'validee' THEN 'a_recuperer' END) AS vat_status
      FROM invoices i JOIN organizations o ON o.id = i.org_id JOIN projects p ON p.id = i.project_id LEFT JOIN vat_recoveries v ON v.invoice_id = i.id
      WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status <> 'annulee'
        AND ${f.project ? tx`p.id = ${f.project}` : tx`true`} AND ${f.entity ? tx`p.legal_entity_id = ${f.entity}` : tx`true`}
        AND ${like ? tx`(i.number ILIKE ${like} OR o.name ILIKE ${like})` : tx`true`}
      ORDER BY i.issue_date DESC LIMIT 500` : [],
    kpi: (await tx`SELECT
        (SELECT json_agg(json_build_object('currency', currency, 'amount', amount)) FROM (SELECT i.currency, sum(i.tax_amount)::float8 AS amount FROM invoices i LEFT JOIN vat_recoveries v ON v.invoice_id = i.id
           WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status = 'validee' AND i.tax_amount > 0 AND coalesce(v.status, 'a_recuperer') IN ('a_recuperer','declaree') GROUP BY i.currency) x) AS vat,
        (SELECT count(*)::int FROM invoices i WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status = 'validee'
           AND i.amount_ttc > coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)) AS to_pay,
        (SELECT count(*)::int FROM invoices i WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status = 'validee' AND i.due_date < current_date
           AND i.amount_ttc > coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)) AS to_pay_late,
        (SELECT json_build_object('base', base_currency, 'quote', quote_currency, 'rate', rate::float8, 'date', rate_date::text) FROM fx_rates
           WHERE (base_currency, quote_currency) IN (('EUR','DJF'), ('DJF','EUR')) ORDER BY rate_date DESC, created_at DESC LIMIT 1) AS fx`)[0]!,
  }));
  const lines: GridLine[] = data.rows.map((r) => ({
    id: String(r.id), poId: String(r.po_id), projectId: String(r.project_id), projectCode: String(r.project_code), entity: String(r.entity_code),
    reference: String(r.reference), status: String(r.status), supplier: String(r.supplier), currency: String(r.currency), lineNo: Number(r.line_no),
    designation: String(r.designation), quantity: String(r.quantity), unit: (r.unit as string) ?? null, unitPrice: String(r.unit_price), taxPct: String(r.tax_pct),
    amountHt: String(r.amount_ht), receivedQty: String(r.received_qty),
  }));
  const totals = new Map<string, Decimal>();
  for (const l of lines) totals.set(l.currency, (totals.get(l.currency) ?? D(0)).plus(l.amountHt));
  const editableCount = lines.filter((l) => l.status === "demande").length;
  const qs = new URLSearchParams(Object.entries({ q: f.q, status: f.status, project: f.project, entity: f.entity }).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <>
      <PageHeader title={t("purchases.title")} description={t("purchases.description")}
        actions={<a href={`/purchases/export${qs ? `?${qs}` : ""}`} className="inline-flex h-9 items-center rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2">{t("purchases.export")}</a>} />
      {(() => {
        const k = data.kpi as { vat: { currency: string; amount: number }[] | null; to_pay: number; to_pay_late: number; fx: { base: string; quote: string; rate: number; date: string } | null };
        const eurDjf = k.fx ? (k.fx.base === "EUR" ? k.fx.rate : 1 / k.fx.rate) : null;
        const tile = (label: string, value: string, sub: React.ReactNode, tone?: string) => (
          <Card><p className="text-xs text-muted">{label}</p><p className={cn("mt-1 text-2xl font-semibold tabular-nums", tone)}>{value}</p><div className="mt-1 text-xs text-muted">{sub}</div></Card>
        );
        return (
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {tile(t("finance.vat.title"), (k.vat ?? []).map((v) => fmt.number(v.amount, { style: "currency", currency: v.currency, maximumFractionDigits: 0 })).join(" · ") || "0",
              <Link href="/finance?view=tva" className="text-accent underline">{t("purchases.kpi.vatLink")}</Link>, (k.vat ?? []).length ? "text-warn" : undefined)}
            {tile(t("purchases.kpi.toPay"), String(k.to_pay), t("purchases.kpi.toPayLate", { n: k.to_pay_late }), k.to_pay_late > 0 ? "text-danger" : undefined)}
            {tile(t("purchases.kpi.fx"), eurDjf ? fmt.number(eurDjf, { maximumFractionDigits: 3 }) : "—",
              k.fx ? t("purchases.kpi.fxSub", { date: fmt.dateTime(new Date(`${k.fx.date}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) })
                : <Link href="/business?view=fx" className="text-accent underline">{t("purchases.kpi.fxMissing")}</Link>, k.fx && k.fx.date < today ? "text-warn" : undefined)}
          </div>
        );
      })()}
      <nav className="mb-4 flex gap-1 border-b border-border" aria-label={t("purchases.title")}>
        {(["lignes", "factures"] as const).map((v) => (
          <Link key={v} href={`/purchases?view=${v}`} aria-current={view === v ? "page" : undefined}
            className={cn("whitespace-nowrap border-b-2 px-3 py-2 text-sm", view === v ? "border-accent font-medium" : "border-transparent text-muted hover:text-fg")}>{t(`purchases.views.${v}`)}</Link>
        ))}
      </nav>
      <FilterBar action="/purchases" q={sp.q} persistKey={`purchases-${view}`} hidden={{ view }} selects={[
        ...(view === "lignes" ? [{ name: "status", label: t("fields.status"), value: f.status ?? "", options: PURCHASE_GRID_STATUSES.map((s) => ({ value: s, label: t(`enums.poStatus.${s}`) })) }] : []),
        { name: "project", label: t("fields.project_id"), value: f.project ?? "", options: data.projects.map((p) => ({ value: String(p.id), label: String(p.code) })) },
        { name: "entity", label: t("fields.legal_entity_id"), value: f.entity ?? "", options: data.options.entities ?? [] },
      ]} />
      {view === "factures" && (data.invoices.length === 0 ? <EmptyState title={t("purchases.invoicesEmpty")} /> : (
        <DataTable rows={data.invoices} rowKey={(r) => String(r.id)}
          rowClassName={(r) => (r.vat_status && vatIsLate(String(r.issue_date), r.vat_status as VatRecoveryStatus, today) ? "bg-danger/5" : undefined)}
          columns={[
            { key: "sup", header: t("purchases.grid.col.supplier"), render: (r) => String(r.supplier) },
            { key: "num", header: t("fields.number"), render: (r) => <Link href={`/finance/invoices/${r.id}`} className="font-mono text-xs hover:underline">{String(r.number)}</Link> },
            { key: "prj", header: t("purchases.grid.col.project"), render: (r) => <Link href={`/projects/${r.project_id}?tab=finances`} className="font-mono text-xs text-muted hover:underline">{String(r.project_code)}</Link> },
            { key: "date", header: t("fields.issue_date"), className: "whitespace-nowrap", render: (r) => fmt.dateTime(new Date(`${r.issue_date}T00:00:00Z`), { dateStyle: "short", timeZone: "UTC" }) },
            { key: "ht", header: "HT", className: "text-right whitespace-nowrap tabular-nums", render: (r) => fmt.number(Number(r.ht), { minimumFractionDigits: 2 }) },
            { key: "tva", header: t("fields.tax_amount"), className: "text-right whitespace-nowrap tabular-nums", render: (r) => fmt.number(Number(r.tva), { minimumFractionDigits: 2 }) },
            { key: "ttc", header: "TTC", className: "text-right whitespace-nowrap tabular-nums", render: (r) => fmt.number(Number(r.ttc), { minimumFractionDigits: 2 }) },
            { key: "ccy", header: t("purchases.grid.col.currency"), render: (r) => String(r.currency) },
            { key: "pay", header: t("purchases.payment"), render: (r) => r.status === "brouillon" ? <Badge>{t("enums.invoiceStatus.brouillon")}</Badge>
              : Number(r.open) <= 0 ? <Badge tone="ok">{t("purchases.paid")}</Badge>
              : <Badge tone={r.due_date && String(r.due_date) < today ? "danger" : "neutral"}>{t("purchases.toPay")}</Badge> },
            { key: "vat", header: t("purchases.vatRecovered"), render: (r) => !r.vat_status ? <span className="text-muted">—</span>
              : vatIsLate(String(r.issue_date), r.vat_status as VatRecoveryStatus, today) ? <Badge tone="danger">{t("purchases.vatLate")}</Badge>
              : <Badge tone={r.vat_status === "recuperee" ? "ok" : r.vat_status === "declaree" ? "info" : r.vat_status === "non_recuperable" ? "neutral" : "warn"}>{t(`enums.vatRecovery.${r.vat_status}`)}</Badge> },
          ]} />
      ))}
      {view === "lignes" && totals.size > 0 && (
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
      {view === "lignes" && canEdit && editableCount > 0 && <p className="mb-2 text-xs text-muted">{t("purchases.grid.help")}</p>}
      {view === "lignes" && (lines.length === 0 ? <EmptyState title={t("purchases.empty")} /> : <PurchasesGrid lines={lines} canEdit={canEdit} />)}
      {view === "lignes" && lines.length >= 500 && <p className="mt-2 text-xs text-muted">{t("purchases.limited")}</p>}
      <p className="mt-3 text-xs text-muted">{t("purchases.newHint")} <Link href="/projects" className="text-accent underline">{t("projects.title")}</Link></p>
    </>
  );
}
