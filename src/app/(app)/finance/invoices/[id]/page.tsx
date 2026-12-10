import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { OrgLink } from "@/components/ui/org-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { DeleteRow, InvoiceActions, InvoicePersonPicker, InvoiceToPayroll, LinesFromPo } from "@/components/finance/finance-client";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Alert, Badge, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { poLineMatch } from "@/lib/domain/finance";
import { loadOptions } from "@/lib/queries/options";
import { InvoiceDashboard, loadInvoiceDashboard } from "./invoice-dashboard";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("invoice");
type R = Record<string, unknown>;

/** Facture détaillée : lignes (quantité, prix, remise, TVA), totaux recalculés, rapprochement avec la commande (fournisseur). */
export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("finance.project");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const data = await dbAsCurrentUser(async (tx) => {
    const [inv] = await tx`SELECT i.*, o.name AS org_name, p.code AS project_code, p.title AS project_title, po.reference AS po_ref
      FROM invoices i JOIN organizations o ON o.id = i.org_id JOIN projects p ON p.id = i.project_id LEFT JOIN purchase_orders po ON po.id = i.po_id WHERE i.id = ${id}`;
    if (!inv) return null;
    const lines = await tx`SELECT l.*, pl.line_no AS po_line_no, pl.unit_price AS po_price, pl.quantity AS po_qty, pl.received_qty,
        (SELECT coalesce(sum(x.quantity), 0) FROM invoice_lines x JOIN invoices xi ON xi.id = x.invoice_id
          WHERE x.po_line_id = l.po_line_id AND x.id <> l.id AND xi.status = 'validee' AND xi.kind = 'facture' AND xi.id <> l.invoice_id) AS billed_other
      FROM invoice_lines l LEFT JOIN po_lines pl ON pl.id = l.po_line_id WHERE l.invoice_id = ${id} ORDER BY l.position, l.created_at`;
    const options = await loadOptions(tx, ["organizations", "pos", "poLines"], { projectId: String(inv.project_id), poId: (inv.po_id as string | null) ?? undefined });
    const dash = await loadInvoiceDashboard(tx, id);
    // Consultant : rattachement d'une facture fournisseur à une personne externe (coût par personne et par projet, données RH)
    const linkable = inv.direction === "fournisseur" && inv.kind === "facture" && can(user.role, "hr.costs");
    const person = linkable ? ((await tx`SELECT person_id FROM invoice_people WHERE invoice_id = ${id}`)[0]?.person_id as string | undefined) ?? null : null;
    const externals = linkable ? (await loadOptions(tx, ["externals"], {})).externals ?? [] : [];
    return { inv, lines, options, dash, linkable, person, externals };
  });
  if (!data) notFound();
  const { inv, lines } = data;
  const ccy = String(inv.currency);
  const money = (v: unknown) => fmt.number(Number(v), { style: "currency", currency: ccy });
  const num = (v: unknown) => fmt.number(Number(v), { maximumFractionDigits: 4 });
  const edit = can(user.role, "finance.edit") && inv.status === "brouillon";
  const ctx = { invoice_id: id };
  const nextPos = lines.reduce((a, l) => Math.max(a, Number(l.position)), 0) + 10;
  const checks = new Map(lines.filter((l) => l.po_line_id).map((l) => [String(l.id), poLineMatch(
    { quantity: String(l.quantity), unit_price: String(l.unit_price), discount_pct: String(l.discount_pct) },
    { unit_price: String(l.po_price), quantity: String(l.po_qty), received_qty: String(l.received_qty), billed_other: String(l.billed_other) })]));
  const issues = [...checks.values()].filter((c) => c.priceGap || c.overReceived).length;

  return (
    <>
      <div id="facture-entete" className="scroll-mt-20">
        <Breadcrumbs items={[{ label: t("nav.finance"), href: inv.direction === "client" ? "/finance?view=creances" : "/finance?view=fournisseurs" },
          { label: `${String(inv.project_code)} — ${t("nav.finance")}`, href: `/projects/${inv.project_id}?tab=finances` }, { label: String(inv.number), mono: true }]} />
      </div>
      <PageHeader title={`${t(inv.direction === "client" ? "finance.invoices.client" : "finance.invoices.supplier")} ${inv.number}`}
        description={<span className="inline-flex flex-wrap items-center gap-2"><StatusBadge kind="invoiceStatus" value={String(inv.status)} />
          {inv.kind === "avoir" ? <Badge tone="info">{t("enums.invoiceKind.avoir")}</Badge> : null}
          <OrgLink id={inv.org_id} name={inv.org_name} />
          <span>{[inv.po_ref ? `${t("fields.po_id")} ${inv.po_ref}` : null,
            inv.draft_number ? t("finance.invoices.draftRef", { ref: String(inv.draft_number) }) : null,
            inv.status === "brouillon" && String(inv.number).startsWith("PROV-") ? t("finance.invoices.provisional") : null].filter(Boolean).join(" · ")}</span></span>}
        actions={can(user.role, "finance.edit") ? <span className="inline-flex flex-wrap gap-2">
          {edit && <EditRecordTrigger kind="invoice" title={String(inv.number)} initial={inv} context={{ project_id: String(inv.project_id), direction: String(inv.direction) }} options={data.options}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>}
          <InvoiceActions id={id} status={String(inv.status)} deletable={false} />
          {inv.direction === "fournisseur" && inv.kind === "facture" && inv.status !== "annulee" && can(user.role, "hr.costs")
            && <InvoiceToPayroll invoiceId={id} number={String(inv.number)} after="/finance?view=paie" />}</span> : null} />

      {data.linkable && (data.externals.length > 0 || data.person) && <div className="mb-4">
        {can(user.role, "finance.edit") ? <InvoicePersonPicker invoiceId={id} personId={data.person} options={data.externals} />
          : <p className="text-sm text-muted">{t("finance.payroll.consultants.person")} : {data.externals.find((o) => o.value === data.person)?.label ?? t("finance.payroll.consultants.none")}</p>}
      </div>}
      <InvoiceDashboard inv={inv} lineCount={lines.length} issues={issues} dash={data.dash} today={(await serverToday())} />

      {issues > 0 && <Alert tone="warn" className="mb-4">{t("finance.invoices.lines.issues", { n: issues })}</Alert>}

      <section id="facture-lignes" className="scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("finance.invoices.lines.title")}</h2>
          {edit && <span className="inline-flex flex-wrap gap-2">
            {inv.po_id && inv.direction === "fournisseur" && lines.length === 0 && <LinesFromPo invoiceId={id} />}
            <CreateRecordButton kind="invoiceLine" title={t("finance.invoices.lines.new")} label={t("finance.invoices.lines.new")} size="sm" variant="outline"
              context={ctx} options={data.options} defaults={{ position: String(nextPos) }} omit={inv.po_id ? [] : ["po_line_id"]} />
          </span>}
        </div>
        <p className="mb-2 text-xs text-muted">{t(lines.length ? "finance.invoices.lines.hint" : "finance.invoices.lines.headerOnly")}</p>
        {lines.length > 0 && (
          <DataTable rows={lines as unknown as R[]} rowKey={(l) => String(l.id)} columns={[
            { key: "d", header: t("fields.description"), render: (l) => <>{edit
              ? <EditRecordTrigger kind="invoiceLine" title={String(l.description)} initial={l} context={ctx} options={data.options}>{String(l.description)}</EditRecordTrigger>
              : String(l.description)}
              {l.po_line_id ? <span className="block text-xs text-muted">{t("finance.invoices.lines.poLine", { n: Number(l.po_line_no) })}</span> : null}</> },
            { key: "q", header: t("fields.quantity"), className: "text-right whitespace-nowrap", render: (l) => `${num(l.quantity)} ${String(l.unit ?? "")}` },
            { key: "p", header: t("fields.unit_price"), className: "text-right whitespace-nowrap", render: (l) => <>{money(l.unit_price)}
              {Number(l.discount_pct) > 0 ? <span className="block text-xs text-muted">−{num(l.discount_pct)} %</span> : null}</> },
            { key: "t", header: t("fields.tax_pct"), className: "text-right", render: (l) => `${num(l.tax_pct)} %` },
            { key: "h", header: t("fields.amount_ht"), className: "text-right whitespace-nowrap font-medium", render: (l) => money(l.amount_ht) },
            { key: "c", header: t("finance.invoices.lines.check"), render: (l) => {
              const c = checks.get(String(l.id));
              if (!c) return null;
              return <span className="flex flex-wrap gap-1">
                {c.priceGap && <Badge tone="warn">{t("finance.invoices.lines.priceGap", { price: money(l.po_price) })}</Badge>}
                {c.overReceived && <Badge tone="danger">{t("finance.invoices.lines.overReceived", { billed: num(c.billed.toString()), received: num(l.received_qty) })}</Badge>}
                {!c.priceGap && !c.overReceived && <Badge tone="ok">{t("finance.invoices.lines.matched")}</Badge>}
              </span>;
            } },
            ...(edit ? [{ key: "x", header: "", className: "text-right", render: (l: R) => <DeleteRow kind="invoiceLine" id={String(l.id)} /> }] : []),
          ]} />
        )}
      </section>
    </>
  );
}
