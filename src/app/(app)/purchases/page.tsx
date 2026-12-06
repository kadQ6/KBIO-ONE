import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { FilterBar } from "@/components/list/filter-bar";
import { PurchasesGrid, type GridLine } from "@/components/finance/purchases-grid";
import { Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { D, Decimal } from "@/lib/domain/money";
import { loadOptions } from "@/lib/queries/options";
import { PURCHASE_GRID_STATUSES, loadPurchaseLines, parseGridFilters } from "@/lib/queries/purchases";

export const metadata = { title: "Achats" };
type SP = { q?: string; status?: string; project?: string; entity?: string };

/** Achats (vue acheteur) : toutes les lignes de commande dans un tableau éditable au clavier, totaux par devise, export Excel. */
export default async function PurchasesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("purchases.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const f = parseGridFilters(sp);
  const canEdit = can(user.role, "purchases.edit");
  const data = await dbAsCurrentUser(async (tx) => ({
    options: await loadOptions(tx, ["entities"]),
    projects: await tx`SELECT id, code FROM projects WHERE archived_at IS NULL AND status NOT IN ('annule') ORDER BY code LIMIT 300`,
    rows: await loadPurchaseLines(tx, f),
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
      <FilterBar action="/purchases" q={sp.q} persistKey="purchases" selects={[
        { name: "status", label: t("fields.status"), value: f.status ?? "", options: PURCHASE_GRID_STATUSES.map((s) => ({ value: s, label: t(`enums.poStatus.${s}`) })) },
        { name: "project", label: t("fields.project_id"), value: f.project ?? "", options: data.projects.map((p) => ({ value: String(p.id), label: String(p.code) })) },
        { name: "entity", label: t("fields.legal_entity_id"), value: f.entity ?? "", options: data.options.entities ?? [] },
      ]} />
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
  );
}
