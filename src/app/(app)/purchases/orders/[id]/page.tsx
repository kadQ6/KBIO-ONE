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
import { loadSiteChoices } from "@/lib/queries/clients";
import { PoCard } from "../../../projects/[id]/purchases-tab";
import { PoDashboard } from "./po-dashboard";
import { ThreeWayCard } from "./three-way";
import { DestinationTable, DossierBar, PackingSummary, EquipmentBlock, PaymentsBlock, ReceiveBlock, Section, type FleetRow } from "./dossier";
import { ShippingForm } from "./dossier-client";
import { dossierSteps } from "@/lib/domain/purchase-dossier";
import { D } from "@/lib/domain/money";
import { threeWayMatch, type MatchInvoiceLine } from "@/lib/domain/finance";
import { serverToday } from "@/lib/time/server";
import { isoDay } from "@/lib/utils";
import { titled } from "@/i18n/metadata";
import { aiStatus } from "@/lib/ai/client";
import { loadPoDocuments, PoDocumentsCard } from "./po-documents";

export const generateMetadata = titled("purchaseOrder");
type R = Record<string, unknown>;

/**
 * Fiche commande = dossier d'achat (2026-12-18) : une seule page, 7 étapes (commander, payer, acheminer, réceptionner, stocker,
 * livrer sur site, remettre au parc). Chaque saisie alimente Finances (paiements) et Parc (équipements) sans ressaisie.
 */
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
    const fleet = await tx`SELECT e.id, e.code, e.po_line_id, e.lifecycle_stage, e.serial_number, e.storage_location, e.delivered_on::text AS delivered_on, e.delivered_to,
        s.name AS site_name, r.received_on::text AS received_on, e.archived_at IS NOT NULL AS archived FROM equipment e LEFT JOIN sites s ON s.id = e.site_id
      LEFT JOIN receipts r ON r.id = e.receipt_id
      WHERE e.po_line_id IN (SELECT id FROM po_lines WHERE po_id = ${id}) ORDER BY e.code`;
    // Dossier : paiements rattachés (RLS finances), sites et emplacements pour la destination des lignes
    const payments = seeFinance ? await tx`SELECT id, paid_on::text AS paid_on, amount::text AS amount, method, reference FROM payments WHERE po_id = ${id} ORDER BY paid_on, created_at` : [];
    const sites = await loadSiteChoices(tx, String(po.project_id));
    const locations = await tx`SELECT l.id AS value, l.name AS label, l.site_id AS site FROM locations l JOIN sites s ON s.id = l.site_id
      WHERE l.archived_at IS NULL AND s.archived_at IS NULL ORDER BY l.name LIMIT 2000`;
    // Pièces du dossier (devis, BC, factures, preuves de paiement, transport, colisage, BL) : propositions pré-remplies
    const docs = await loadPoDocuments(tx, id, po, { finance: seeFinance, financeEdit: can(user.role, "finance.edit"), edit: can(user.role, "purchases.edit") });
    const ai = await aiStatus(tx);
    return { po, lines, receipts, invoices, billed, options, invLines, fleet, payments, sites, locations, docs, ai };
  });
  if (!data) notFound();
  const { po } = data;
  const currency = String(po.project_currency);
  const canEdit = can(user.role, "purchases.edit") && po.project_status !== "cloture_final";
  const today = await serverToday();
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy });
  const cancelled = po.status === "annulee";
  const sent = ["envoyee", "recue_partielle", "recue"].includes(String(po.status));
  const totalTtc = data.lines.reduce((a, l) => a.plus(D(String(l.quantity)).mul(String(l.unit_price)).mul(D(100).plus(String(l.tax_pct)).div(100))), D(0));
  const fleet: FleetRow[] = data.fleet.map((e) => ({ id: String(e.id), code: String(e.code), lineId: String(e.po_line_id), serial: (e.serial_number as string | null) ?? null,
    storage: (e.storage_location as string | null) ?? null, deliveredOn: (e.delivered_on as string | null) ?? null, deliveredTo: (e.delivered_to as string | null) ?? null,
    stage: (e.lifecycle_stage as string | null) ?? null, site: (e.site_name as string | null) ?? null, archived: !!e.archived, receivedOn: (e.received_on as string | null) ?? null }));
  const dossier = dossierSteps({
    status: String(po.status), totalTtc: totalTtc.toFixed(2),
    paid: seeFinance ? data.payments.reduce((a, p) => a.plus(String(p.amount)), D(0)).toFixed(2) : null,
    shippedOn: po.shipped_on ? isoDay(po.shipped_on) : null, trackingRef: (po.tracking_ref as string | null) ?? null, arrivedOn: po.arrived_on ? isoDay(po.arrived_on) : null,
    receivedUnits: data.lines.reduce((a, l) => a + Math.floor(Number(l.received_qty)), 0),
    fleet: fleet.map((e) => ({ storageLocation: e.storage, deliveredOn: e.deliveredOn, stage: e.stage, archived: e.archived })),
  });
  const st = (k: (typeof dossier.steps)[number]["key"]) => dossier.steps.find((s) => s.key === k)!.state;

  return (
    <>
      <Breadcrumbs items={[{ label: t("nav.purchases"), href: "/purchases?view=commandes" }, { label: `${String(po.project_code)} — ${t("finance.po.title")}`, href: `/projects/${po.project_id}?tab=achats` }, { label: String(po.reference), mono: true }]} />
      <PageHeader title={t("poDash.title", { ref: String(po.reference) })}
        description={<span className="inline-flex flex-wrap items-center gap-2"><StatusBadge kind="poStatus" value={String(po.status)} />
          <OrgLink id={po.supplier_org_id} name={po.supplier_name} /><span>· {`${po.project_code} — ${po.project_title}`}</span></span>} />

      <DossierBar steps={dossier.steps} current={dossier.current} />

      <PoDocumentsCard poId={id} docs={data.docs} currency={String(po.currency)} today={today} canEdit={canEdit && !cancelled} seeFinance={seeFinance}
        ai={data.ai.ok} aiReason={data.ai.ok ? null : data.ai.reason}
        lineOpts={data.lines.map((l) => ({ value: String(l.id), label: `${String(l.line_no)}. ${String(l.reference ? `${l.reference} — ` : "")}${String(l.designation).slice(0, 60)}` }))} />

      <PoDashboard po={po as R} lines={data.lines as R[]} receipts={data.receipts as R[]} invoices={data.invoices as R[]} seeFinance={seeFinance}
        projectCurrency={currency} today={today} canApprove={can(user.role, "purchases.approve")} canSend={can(user.role, "purchases.send")} canEdit={canEdit} tilesOnly />

      <Section step="commander" n={1} state={st("commander")} help={t("dossier.help.commander")}>
        <div id="commande-lignes" className="scroll-mt-20">
          <PoCard po={po as R} data={data} currency={currency} canEdit={canEdit} canApprove={can(user.role, "purchases.approve")} canSend={can(user.role, "purchases.send")} hideReceive />
        </div>
        <DestinationTable lines={data.lines as R[]} sites={data.sites} projectId={String(po.project_id)} locations={data.locations.map((l) => ({ value: String(l.value), label: String(l.label), site: String(l.site) }))}
          canEdit={canEdit && !cancelled} />
      </Section>

      <Section step="payer" n={2} state={st("payer")} help={seeFinance ? t("dossier.help.payer") : t("dossier.pay.financeOnly")}>
        {seeFinance ? <PaymentsBlock poId={id} payments={data.payments as R[]} currency={String(po.currency)} totalTtc={totalTtc.toFixed(2)}
          canPay={can(user.role, "finance.edit")} today={today} open={sent} /> : null}
      </Section>

      <Section step="acheminer" n={3} state={st("acheminer")} help={sent ? t("dossier.help.acheminer") : t("dossier.ship.notSent")}>
        {sent ? <ShippingForm poId={id} today={today} disabled={!canEdit} initial={{
          shipping_mode: String(po.shipping_mode ?? ""), forwarder: String(po.forwarder ?? ""), tracking_ref: String(po.tracking_ref ?? ""),
          shipped_on: po.shipped_on ? isoDay(po.shipped_on) : "", eta: po.eta ? isoDay(po.eta) : "",
          customs_status: String(po.customs_status ?? ""), arrived_on: po.arrived_on ? isoDay(po.arrived_on) : "" }} /> : null}
        <PackingSummary po={po as R} />
      </Section>

      <Section step="receptionner" n={4} state={st("receptionner")} help={t("dossier.help.receptionner")}>
        <ReceiveBlock lines={data.lines as R[]} fleet={fleet} receivable={po.status === "envoyee" || po.status === "recue_partielle"} canEdit={canEdit}
          canAddFleet={can(user.role, "biomedical.edit")} today={today} />
      </Section>

      <Section step="stocker" n={5} state={st("stocker")} help={t("dossier.help.stocker")}>
        <EquipmentBlock fleet={fleet} mode="stock" canEdit={can(user.role, "biomedical.edit")} today={today} />
      </Section>

      <Section step="livrer" n={6} state={st("livrer")} help={t("dossier.help.livrer")}>
        <EquipmentBlock fleet={fleet} mode="deliver" canEdit={can(user.role, "biomedical.edit")} today={today} />
      </Section>

      <Section step="parc" n={7} state={st("parc")} help={t("dossier.help.parc")}>
        <EquipmentBlock fleet={fleet} mode="parc" canEdit={false} today={today} />
      </Section>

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
