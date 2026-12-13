import Link from "next/link";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { OrgLink } from "@/components/ui/org-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { StatusBadge } from "@/components/status-badges";
import { Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { loadOptions } from "@/lib/queries/options";
import { PoCard } from "../../../projects/[id]/purchases-tab";
import { PoDashboard } from "./po-dashboard";
import { ThreeWayCard } from "./three-way";
import { FleetCard } from "./fleet-card";
import { threeWayMatch, type MatchInvoiceLine } from "@/lib/domain/finance";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("purchaseOrder");
type R = Record<string, unknown>;

/** Fiche commande (2026-12-09) : tableau de bord (flux demande → facture), lignes et réceptions, factures rattachées (si droits finances). */
export default async function PurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("purchases.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const seeFinance = can(user.role, "finance.project");
  const data = await dbAsCurrentUser(async (tx) => {
    const [po] = await tx`SELECT po.*, o.name AS supplier_name, u.full_name AS approver, p.code AS project_code, p.title AS project_title,
        p.currency AS project_currency, p.status AS project_status
      FROM purchase_orders po JOIN organizations o ON o.id = po.supplier_org_id JOIN projects p ON p.id = po.project_id
      LEFT JOIN users u ON u.id = po.approved_by WHERE po.id = ${id}`;
    if (!po) return null;
    const lines = await tx`SELECT * FROM po_lines WHERE po_id = ${id} ORDER BY line_no`;
    const receipts = await tx`SELECT r.*, u.full_name AS author FROM receipts r JOIN po_lines l ON l.id = r.po_line_id
      LEFT JOIN users u ON u.id = r.created_by WHERE l.po_id = ${id} ORDER BY r.received_on DESC`;
    const invoices = seeFinance ? await tx`SELECT id, number, kind, status, issue_date::text AS issue_date, due_date::text AS due_date, amount_ht::text AS amount_ht, currency
      FROM invoices WHERE po_id = ${id} ORDER BY issue_date DESC` : [];
    const billed = seeFinance ? await tx`SELECT po_id, sum(CASE WHEN kind = 'avoir' THEN -1 ELSE 1 END * amount_ht)::text AS ht FROM invoices
      WHERE po_id = ${id} AND status = 'validee' GROUP BY po_id` : [];
    // Contrôle à trois voies : lignes des factures validées rattachées à la commande (ou à l'une de ses lignes)
    const invLines = seeFinance ? await tx`SELECT il.invoice_id, i.number, i.kind, il.po_line_id, il.reference, il.description, il.quantity::text AS quantity,
        il.unit_price::text AS unit_price, il.discount_pct::text AS discount_pct
      FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
      WHERE i.status = 'validee' AND i.direction = 'fournisseur'
        AND (i.po_id = ${id} OR il.po_line_id IN (SELECT id FROM po_lines WHERE po_id = ${id}))
      ORDER BY i.issue_date, i.number, il.position` : [];
    const options = await loadOptions(tx, ["suppliers"]);
    // Interconnexion parc : équipements créés depuis les lignes de cette commande, archivés compris (ils gardent leur unité reçue) (RLS : visibles selon les droits biomédicaux)
    const fleet = await tx`SELECT e.id, e.code, e.po_line_id, e.lifecycle_stage, r.received_on::text AS received_on, e.archived_at IS NOT NULL AS archived FROM equipment e
      LEFT JOIN receipts r ON r.id = e.receipt_id WHERE e.po_line_id IN (SELECT id FROM po_lines WHERE po_id = ${id}) ORDER BY e.code`;
    return { po, lines, receipts, invoices, billed, options, invLines, fleet };
  });
  if (!data) notFound();
  const { po } = data;
  const currency = String(po.project_currency);
  const canEdit = can(user.role, "purchases.edit") && po.project_status !== "cloture_final";
  const today = await serverToday();
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy });

  return (
    <>
      <Breadcrumbs items={[{ label: t("nav.purchases"), href: "/purchases?view=commandes" }, { label: `${String(po.project_code)} — ${t("finance.po.title")}`, href: `/projects/${po.project_id}?tab=achats` }, { label: String(po.reference), mono: true }]} />
      <PageHeader title={t("poDash.title", { ref: String(po.reference) })}
        description={<span className="inline-flex flex-wrap items-center gap-2"><StatusBadge kind="poStatus" value={String(po.status)} />
          <OrgLink id={po.supplier_org_id} name={po.supplier_name} /><span>· {`${po.project_code} — ${po.project_title}`}</span></span>} />

      <PoDashboard po={po as R} lines={data.lines as R[]} receipts={data.receipts as R[]} invoices={data.invoices as R[]} seeFinance={seeFinance}
        projectCurrency={currency} today={today} canApprove={can(user.role, "purchases.approve")} canSend={can(user.role, "purchases.send")} canEdit={canEdit} />

      <div id="commande-lignes" className="scroll-mt-20">
        <PoCard po={po as R} data={data} currency={currency} canEdit={canEdit} canApprove={can(user.role, "purchases.approve")} canSend={can(user.role, "purchases.send")} />
      </div>

      <FleetCard lines={data.lines.map((l) => ({ id: String(l.id), line_no: Number(l.line_no), designation: String(l.designation), received: Math.floor(Number(l.received_qty)) }))}
        fleet={data.fleet.map((e) => ({ id: String(e.id), code: String(e.code), lineId: String(e.po_line_id), receivedOn: (e.received_on as string | null) ?? null, archived: !!e.archived }))} canAdd={can(user.role, "biomedical.edit")} />

      {seeFinance && <ThreeWayCard currency={String(po.currency)}
        match={threeWayMatch(data.lines.map((l) => ({ id: String(l.id), line_no: Number(l.line_no), reference: (l.reference as string | null) ?? null, designation: String(l.designation),
          quantity: String(l.quantity), unit_price: String(l.unit_price), received_qty: String(l.received_qty) })), data.invLines as unknown as MatchInvoiceLine[])}
        hasInvoices={data.invoices.some((i) => i.status === "validee")} />}

      {seeFinance && (
        <Card className="mt-4">
          <h2 id="commande-factures" className="mb-2 scroll-mt-20 text-sm font-semibold">{t("poDash.invoices")}</h2>
          {data.invoices.length === 0 ? <EmptyState title={t("poDash.noInvoice")} /> : (
            <DataTable rows={data.invoices as R[]} rowKey={(i) => String(i.id)} columns={[
              { key: "n", header: t("fields.number"), render: (i) => <Link href={`/finance/invoices/${i.id}`} className="text-accent hover:underline">{String(i.number)}</Link> },
              { key: "st", header: t("fields.status"), render: (i) => <StatusBadge kind="invoiceStatus" value={String(i.status)} /> },
              { key: "k", header: t("fields.kind"), hideOnMobile: true, render: (i) => t(`enums.invoiceKind.${i.kind}`) },
              { key: "d", header: t("fields.issue_date"), hideOnMobile: true, render: (i) => fmt.dateTime(new Date(`${i.issue_date}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) },
              { key: "ht", header: t("fields.amount_ht"), className: "whitespace-nowrap text-right", render: (i) => money(i.amount_ht, String(i.currency)) },
            ]} />
          )}
        </Card>
      )}
    </>
  );
}
