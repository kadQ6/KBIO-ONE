import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Download } from "lucide-react";
import { FilterBar } from "@/components/list/filter-bar";
import { Pagination, pageParam } from "@/components/list/pagination";
import { StatusBadge } from "@/components/status-badges";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { PO_STATUSES } from "@/lib/domain/finance";
import {
  PURCHASE_VIEWS, parsePurchaseFilters, poLineRows, poRows, poTotals, purchaseFilterOptions, quoteRows, rfqRows, type PurchaseView,
} from "@/lib/queries/purchasing";
import { cn } from "@/lib/utils";

export const metadata = { title: "Achats" };
type SP = Record<string, string | undefined>;

/** Achats : vue transverse de type tableur (commandes, lignes, consultations, devis) — tous projets et opportunités autorisés. */
export default async function PurchasesPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requirePage("purchases.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const view: PurchaseView = (PURCHASE_VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as PurchaseView) : "commandes";
  const f = parsePurchaseFilters(sp);
  const page = pageParam(sp.page);
  const size = view === "lignes" ? 100 : 50;
  const offset = (page - 1) * size;

  const data = await dbAsCurrentUser(async (tx) => {
    const opts = await purchaseFilterOptions(tx);
    const totals = await poTotals(tx, { ...f, status: view === "commandes" || view === "lignes" ? f.status : null });
    const rows = view === "commandes" ? await poRows(tx, f, size + 1, offset)
      : view === "lignes" ? await poLineRows(tx, f, size + 1, offset)
      : view === "consultations" ? await rfqRows(tx, f, size + 1, offset)
      : await quoteRows(tx, f, size + 1, offset);
    return { opts, totals, rows };
  });
  const rows = data.rows.slice(0, size);
  const num = (v: unknown, digits = 2) => fmt.number(Number(v), { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy, maximumFractionDigits: 2 });
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(`${String(v)}T12:00:00Z`), { dateStyle: "short", timeZone: "UTC" }) : "—");
  const pct = (a: unknown, b: unknown) => (Number(b) > 0 ? Math.round((Number(a) / Number(b)) * 100) : 0);
  const params = { view, q: f.q ?? undefined, status: f.status ?? undefined, project: f.project ?? undefined, supplier: f.supplier ?? undefined, currency: f.currency ?? undefined };
  const exportHref = `/purchases/export?${new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]).toString()}`;
  const toApprove = data.totals.reduce((a, x) => a + x.to_approve, 0);

  const th = "sticky top-0 z-10 border-b border-border bg-surface-2 px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-muted whitespace-nowrap";
  const td = "border-b border-r border-border px-2 py-1.5 align-top last:border-r-0";
  const tdNum = cn(td, "text-right tabular-nums whitespace-nowrap");

  return (
    <div>
      <PageHeader title={t("purchases.title")} description={t("purchases.hint")}
        actions={<a href={exportHref} className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm font-medium hover:bg-surface-2">
          <Download className="h-4 w-4" aria-hidden />{t("purchases.export")}</a>} />

      {/* Synthèse par devise (aucune addition entre devises) */}
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <p className="text-sm text-muted">{t("purchases.kpi.toApprove")}</p>
          <p className={cn("mt-1 text-2xl font-semibold tabular-nums", toApprove > 0 ? "text-warn" : "text-fg")}>{toApprove}</p>
          <Link href="/purchases?view=commandes&status=demande" className="mt-1 block text-xs text-accent hover:underline">{t("purchases.kpi.toApproveLink")}</Link>
        </Card>
        {data.totals.length === 0 ? (
          <Card className="sm:col-span-1 xl:col-span-3"><p className="text-sm text-muted">{t("purchases.kpi.none")}</p></Card>
        ) : data.totals.slice(0, 3).map((x) => (
          <Card key={x.currency}>
            <p className="text-sm text-muted">{t("purchases.kpi.committed", { currency: x.currency })}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{money(x.ht, x.currency)}</p>
            <p className="mt-1 text-xs text-muted">{t("purchases.kpi.received", { pct: pct(x.received, x.ht), n: x.n })}</p>
          </Card>
        ))}
      </div>

      <nav className="mb-3 flex gap-1 overflow-x-auto border-b border-border" aria-label={t("purchases.title")}>
        {PURCHASE_VIEWS.map((v) => (
          <Link key={v} href={`/purchases?view=${v}`} aria-current={view === v ? "page" : undefined}
            className={cn("whitespace-nowrap border-b-2 px-3 py-2 text-sm", view === v ? "border-accent font-medium" : "border-transparent text-muted hover:text-fg")}>
            {t(`purchases.view.${v}`)}
          </Link>
        ))}
      </nav>

      <FilterBar action="/purchases" q={f.q ?? undefined} persistKey={`purchases-${view}`} hidden={{ view }} selects={[
        ...(view === "commandes" || view === "lignes" ? [
          { name: "status", label: t("fields.status"), value: f.status ?? "", options: PO_STATUSES.map((s) => ({ value: s, label: t(`enums.poStatus.${s}`) })) },
          { name: "project", label: t("fields.project_id"), value: f.project ?? "", options: data.opts.projects },
        ] : []),
        { name: "supplier", label: t("purchases.col.supplier"), value: f.supplier ?? "", options: data.opts.suppliers },
        ...(view !== "consultations" ? [{ name: "currency", label: t("fields.currency"), value: f.currency ?? "", options: data.opts.currencies }] : []),
      ]} />

      {rows.length === 0 ? <EmptyState title={t(f.q || f.status || f.project || f.supplier || f.currency ? "resources.emptyFiltered" : `purchases.empty.${view}`)} /> : (
        <div tabIndex={0} className="max-h-[70vh] overflow-auto rounded-lg border border-border bg-surface focus-visible:outline-2 focus-visible:outline-accent">
          <table className="w-full border-separate border-spacing-0 text-[13px]">
            {view === "commandes" && (
              <>
                <thead><tr>
                  {["reference", "project", "supplier", "status", "date", "category", "currency", "amountHt", "received", "invoiced", "lines"].map((k) =>
                    <th key={k} scope="col" className={cn(th, ["amountHt", "received", "invoiced", "lines"].includes(k) && "text-right")}>{t(`purchases.col.${k}`)}</th>)}
                </tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={String(r.id)} className="hover:bg-surface-2/50">
                    <td className={cn(td, "whitespace-nowrap font-mono")}><Link href={`/projects/${r.project_id}?tab=achats`} className="text-accent hover:underline">{String(r.reference)}</Link></td>
                    <td className={cn(td, "whitespace-nowrap")}><span className="font-mono text-xs">{String(r.project_code)}</span></td>
                    <td className={td}>{String(r.supplier)}</td>
                    <td className={td}><StatusBadge kind="poStatus" value={String(r.status)} /></td>
                    <td className={cn(td, "whitespace-nowrap")}>{d(r.ordered_on)}</td>
                    <td className={td}>{r.budget_category ? t(`enums.budgetCategory.${r.budget_category}`) : "—"}</td>
                    <td className={td}>{String(r.currency)}</td>
                    <td className={tdNum}>{num(r.amount_ht)}</td>
                    <td className={tdNum}>{pct(r.received_ht, r.amount_ht)} %</td>
                    <td className={tdNum}>{num(r.invoiced_ht)}</td>
                    <td className={tdNum}>{Number(r.line_count)}</td>
                  </tr>
                ))}</tbody>
              </>
            )}
            {view === "lignes" && (
              <>
                <thead><tr>
                  {["reference", "project", "supplier", "line", "designation", "qty", "unit", "unitPrice", "amountHt", "currency", "receivedQty", "remainingQty", "status"].map((k) =>
                    <th key={k} scope="col" className={cn(th, ["line", "qty", "unitPrice", "amountHt", "receivedQty", "remainingQty"].includes(k) && "text-right")}>{t(`purchases.col.${k}`)}</th>)}
                </tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={String(r.id)} className="hover:bg-surface-2/50">
                    <td className={cn(td, "whitespace-nowrap font-mono")}><Link href={`/projects/${r.project_id}?tab=achats`} className="text-accent hover:underline">{String(r.reference)}</Link></td>
                    <td className={cn(td, "whitespace-nowrap font-mono text-xs")}>{String(r.project_code)}</td>
                    <td className={td}>{String(r.supplier)}</td>
                    <td className={tdNum}>{Number(r.line_no)}</td>
                    <td className={cn(td, "min-w-64")}>{String(r.designation)}</td>
                    <td className={tdNum}>{num(r.quantity, 4)}</td>
                    <td className={td}>{String(r.unit ?? "—")}</td>
                    <td className={tdNum}>{num(r.unit_price)}</td>
                    <td className={tdNum}>{num(r.amount_ht)}</td>
                    <td className={td}>{String(r.currency)}</td>
                    <td className={tdNum}>{num(r.received_qty, 4)}</td>
                    <td className={cn(tdNum, Number(r.remaining_qty) > 0 && "text-warn")}>{num(r.remaining_qty, 4)}</td>
                    <td className={td}><StatusBadge kind="poStatus" value={String(r.status)} /></td>
                  </tr>
                ))}</tbody>
              </>
            )}
            {view === "consultations" && (
              <>
                <thead><tr>
                  {["consultation", "opportunity", "lot", "dueDate", "status", "suppliers", "waiting", "answered", "declined", "reminders", "quotes"].map((k) =>
                    <th key={k} scope="col" className={cn(th, ["suppliers", "waiting", "answered", "declined", "reminders", "quotes"].includes(k) && "text-right")}>{t(`purchases.col.${k}`)}</th>)}
                </tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={String(r.id)} className="hover:bg-surface-2/50">
                    <td className={td}><Link href={`/business/opportunities/${r.opportunity_id}?tab=consultation`} className="text-accent hover:underline">{String(r.title)}</Link>
                      {r.supplier_names ? <span className="block text-xs text-muted">{String(r.supplier_names)}</span> : null}</td>
                    <td className={td}>{String(r.opportunity)}</td>
                    <td className={td}>{String(r.lot ?? "—")}</td>
                    <td className={cn(td, "whitespace-nowrap")}>{d(r.due_date)}</td>
                    <td className={td}><StatusBadge kind="rfqStatus" value={String(r.status)} /></td>
                    <td className={tdNum}>{Number(r.suppliers)}</td>
                    <td className={cn(tdNum, Number(r.waiting) > 0 && "text-warn")}>{Number(r.waiting)}</td>
                    <td className={tdNum}>{Number(r.answered)}</td>
                    <td className={tdNum}>{Number(r.declined)}</td>
                    <td className={tdNum}>{Number(r.reminders)}</td>
                    <td className={tdNum}>{Number(r.quotes)}</td>
                  </tr>
                ))}</tbody>
              </>
            )}
            {view === "devis" && (
              <>
                <thead><tr>
                  {["supplier", "opportunity", "quoteRef", "date", "validity", "currency", "amountHt", "options", "lines", "leadTime", "warranty", "incoterm", "included", "status", "compare"].map((k) =>
                    <th key={k} scope="col" className={cn(th, ["amountHt", "options", "lines", "leadTime", "warranty"].includes(k) && "text-right")}>{t(`purchases.col.${k}`)}</th>)}
                </tr></thead>
                <tbody>{rows.map((r) => {
                  const expired = r.validity_date && String(r.validity_date) < new Date().toISOString().slice(0, 10);
                  return (
                    <tr key={String(r.id)} className="hover:bg-surface-2/50">
                      <td className={td}>{String(r.supplier)}</td>
                      <td className={td}>{String(r.opportunity)}</td>
                      <td className={cn(td, "whitespace-nowrap font-mono text-xs")}>{String(r.quote_ref ?? "—")}</td>
                      <td className={cn(td, "whitespace-nowrap")}>{d(r.quote_date)}</td>
                      <td className={cn(td, "whitespace-nowrap", expired && "text-danger")}>{d(r.validity_date)}</td>
                      <td className={td}>{String(r.currency)}</td>
                      <td className={tdNum}>{num(r.amount_ht)}</td>
                      <td className={tdNum}>{Number(r.options_ht) > 0 ? num(r.options_ht) : "—"}</td>
                      <td className={tdNum}>{Number(r.line_count)}</td>
                      <td className={tdNum}>{r.lead_time_days !== null ? t("purchases.days", { n: Number(r.lead_time_days) }) : "—"}</td>
                      <td className={tdNum}>{r.warranty_months !== null ? t("purchases.months", { n: Number(r.warranty_months) }) : "—"}</td>
                      <td className={td}>{String(r.incoterm ?? "—")}</td>
                      <td className={td}><span className="flex flex-wrap gap-1">
                        {r.transport_included ? <Badge tone="neutral">{t("purchases.transport")}</Badge> : null}
                        {r.training_included ? <Badge tone="neutral">{t("purchases.training")}</Badge> : null}
                      </span></td>
                      <td className={td}><StatusBadge kind="quoteStatus" value={String(r.status)} /></td>
                      <td className={cn(td, "whitespace-nowrap")}><Link href={`/business/opportunities/${r.opportunity_id}?tab=comparatif`} className="text-accent hover:underline">{t("purchases.compare")}</Link></td>
                    </tr>
                  );
                })}</tbody>
              </>
            )}
          </table>
        </div>
      )}
      <Pagination page={page} hasMore={data.rows.length > size} basePath="/purchases" params={params} />
    </div>
  );
}
