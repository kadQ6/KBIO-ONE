import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ExpenseActions, ExpenseReceipt, VatRecoveryEditor } from "@/components/finance/finance-client";
import { EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Card, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import type { VatRecoveryStatus } from "@/lib/domain/finance";
import { loadOptions } from "@/lib/queries/options";
import { isoDay } from "@/lib/utils";
import { ExpenseDashboard, loadExpenseDashboard } from "./expense-dashboard";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("expense");
type R = Record<string, unknown>;

/** Fiche note de frais (2026-12-10) : tableau de bord (montant, TVA récupérable, remboursement, notes de la personne), puis le détail. */
export default async function ExpensePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("finance.project");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const canEdit = can(user.role, "finance.edit");
  const data = await dbAsCurrentUser(async (tx) => {
    const [e] = await tx`SELECT e.*, coalesce(hp.full_name, u.full_name) AS who, p.code AS project_code, p.title AS project_title,
        p.currency AS project_currency, c.full_name AS author, doc.filename AS doc_filename, doc.mime_type AS doc_mime, doc.size_bytes AS doc_size
      FROM expenses e JOIN projects p ON p.id = e.project_id LEFT JOIN hr_people hp ON hp.id = e.person_id LEFT JOIN users u ON u.id = e.employee_id
      LEFT JOIN users c ON c.id = e.created_by LEFT JOIN documents doc ON doc.id = e.document_id WHERE e.id = ${id}`;
    if (!e) return null;
    const dash = await loadExpenseDashboard(tx, e as R);
    const options = canEdit && e.status === "soumise" ? await loadOptions(tx, ["users", "hrPeople"], { projectId: String(e.project_id) }) : {};
    return { e: e as R, dash, options };
  });
  if (!data) notFound();
  const { e, dash } = data;
  const ccy = String(e.currency);
  const money = (v: unknown, c = ccy) => fmt.number(Number(v), { style: "currency", currency: c });
  const d = (v: unknown) => fmt.dateTime(new Date(`${isoDay(v)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const today = await serverToday();
  const status = String(e.status);
  const vatEligible = (status === "approuvee" || status === "remboursee") && Number(e.tax_amount) > 0;
  const finances = `/projects/${e.project_id}?tab=finances`;
  const rows: [string, React.ReactNode][] = [
    [t("fields.spent_on"), d(e.spent_on)],
    [t("fields.category"), t(`enums.expenseCategory.${e.category}`)],
    [t("expenseDash.who"), e.who ? String(e.who) : "—"],
    [t("fields.amount_ttc"), money(e.amount_ttc)],
    [t("fields.tax_amount"), money(e.tax_amount)],
    [t("expenseDash.ht"), money(Number(e.amount_ttc) - Number(e.tax_amount))],
    ...(ccy !== String(e.project_currency) ? [[t("expenseDash.fx"), e.fx_date ? `1 ${ccy} = ${fmt.number(Number(e.fx_rate), { maximumFractionDigits: 6 })} ${e.project_currency} (${d(e.fx_date)})` : "—"] as [string, React.ReactNode]] : []),
    ...(e.reimbursed_on ? [[t("expenseDash.reimbursedOn"), d(e.reimbursed_on)] as [string, React.ReactNode]] : []),
    [t("expenseDash.createdBy"), [e.author, d(e.created_at)].filter(Boolean).join(" · ")],
  ];

  return (
    <>
      <nav id="note-entete" className="mb-1 scroll-mt-20 text-xs text-muted">
        <Link href={`${finances}#notes-de-frais`} className="hover:underline">{String(e.project_code)} — {t("finance.expenses.title")}</Link> / {String(e.label)}
      </nav>
      <PageHeader title={t("expenseDash.title", { label: String(e.label) })}
        description={<span className="inline-flex flex-wrap items-center gap-2"><StatusBadge kind="expenseStatus" value={status} />
          <span>{[e.who, t(`enums.expenseCategory.${e.category}`), `${e.project_code} — ${e.project_title}`].filter(Boolean).join(" · ")}</span></span>}
        actions={canEdit ? <span className="inline-flex flex-wrap items-center gap-2">
          {status === "soumise" && <EditRecordTrigger kind="expense" title={String(e.label)} initial={e} context={{ project_id: String(e.project_id) }} options={data.options}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>}
          <ExpenseActions id={id} status={status} />
          {vatEligible && <VatRecoveryEditor invoiceId={id} label={String(e.label)} status={((dash.vat?.status as VatRecoveryStatus | undefined) ?? "a_recuperer")}
            period={(dash.vat?.declared_period as string | null) ?? null} recoveredOn={(dash.vat?.recovered_on as string | null) ?? null} notes={(dash.vat?.notes as string | null) ?? null} />}
        </span> : null} />

      <ExpenseDashboard e={e} dash={dash} today={today} projectCurrency={String(e.project_currency)} canEdit={canEdit} />

      <Card>
        <h2 id="note-justificatif" className="mb-3 scroll-mt-20 text-sm font-semibold">{t("finance.receipt.title")}</h2>
        <ExpenseReceipt expenseId={id} status={status} canEdit={canEdit}
          doc={e.document_id && e.doc_filename ? { id: String(e.document_id), filename: String(e.doc_filename), mime: String(e.doc_mime), size: Number(e.doc_size) } : null} />
      </Card>

      <Card className="mt-4">
        <h2 id="note-detail" className="mb-3 scroll-mt-20 text-sm font-semibold">{t("expenseDash.detail")}</h2>
        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3 border-b border-border/60 py-1"><dt className="text-muted">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}
        </dl>
      </Card>
    </>
  );
}
