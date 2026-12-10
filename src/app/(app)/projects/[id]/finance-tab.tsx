import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { isoDay } from "@/lib/utils";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Badge, Card, EmptyState } from "@/components/ui/feedback";
import { BudgetButtons, DeleteRow, ExpenseActions, InvoiceActions, PayInvoiceButton, ValidateBudget } from "@/components/finance/finance-client";
import { FinanceKpis } from "@/components/finance/kpis";
import type { Tx } from "@/lib/db";
import { invoiceOpen, type FinInvoice } from "@/lib/domain/finance";
import { D } from "@/lib/domain/money";
import { loadFinance, loadMonthly } from "@/lib/queries/finance";
import { loadOptions } from "@/lib/queries/options";
import { serverToday } from "@/lib/time/server";


export async function loadProjectFinanceTab(tx: Tx, projectId: string, budgetId?: string) {
  const fin = (await loadFinance(tx, [projectId])).get(projectId)!;
  const contracts = await tx`SELECT c.*, o.name AS client_name FROM contracts c LEFT JOIN organizations o ON o.id = c.client_org_id WHERE c.project_id = ${projectId} ORDER BY c.signed_on NULLS LAST, c.created_at`;
  const budgets = await tx`SELECT b.*, u.full_name AS validator FROM budgets b LEFT JOIN users u ON u.id = b.validated_by WHERE b.project_id = ${projectId} ORDER BY b.revision_no DESC`;
  const budget = budgets.find((b) => b.id === budgetId) ?? budgets[0];
  const budgetLines = budget ? await tx`SELECT * FROM budget_lines WHERE budget_id = ${budget.id as string} ORDER BY category, month NULLS FIRST, label` : [];
  const invoices = await tx`SELECT i.*, o.name AS org_name, po.reference AS po_ref, c.number AS credited_number,
      (SELECT count(*)::int FROM invoice_lines WHERE invoice_id = i.id) AS line_count,
      (SELECT coalesce(sum(amount), 0)::text FROM payment_allocations WHERE invoice_id = i.id) AS allocated,
      (SELECT coalesce(sum(amount_ttc), 0)::text FROM invoices x WHERE x.credited_invoice_id = i.id AND x.status = 'validee') AS credited
    FROM invoices i JOIN organizations o ON o.id = i.org_id LEFT JOIN purchase_orders po ON po.id = i.po_id LEFT JOIN invoices c ON c.id = i.credited_invoice_id
    WHERE i.project_id = ${projectId} ORDER BY i.issue_date DESC, i.created_at DESC`;
  const expenses = await tx`SELECT e.*, coalesce(hp.full_name, u.full_name) AS employee FROM expenses e LEFT JOIN users u ON u.id = e.employee_id
    LEFT JOIN hr_people hp ON hp.id = e.person_id WHERE e.project_id = ${projectId} ORDER BY e.spent_on DESC`;
  // Paiements disponibles (avances / reliquats) pour affectation : même tiers, montant non affecté
  const freePayments = await tx`SELECT p.id, p.org_id, p.currency, p.direction, p.paid_on, p.amount - coalesce((SELECT sum(amount) FROM payment_allocations WHERE payment_id = p.id), 0) AS free
    FROM payments p WHERE p.org_id IN (SELECT org_id FROM invoices WHERE project_id = ${projectId})
      AND p.amount > coalesce((SELECT sum(amount) FROM payment_allocations WHERE payment_id = p.id), 0)`;
  // Paiements affectés aux factures du projet (consultation, correction, suppression)
  const invoicePayments = await tx`SELECT a.invoice_id, a.amount AS allocated, p.*, EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.payment_id = p.id) AS reconciled
    FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN invoices i ON i.id = a.invoice_id WHERE i.project_id = ${projectId} ORDER BY p.paid_on, p.created_at`;
  const monthly = await loadMonthly(tx, projectId, fin.hrDetail);
  const [offer] = await tx`SELECT source_proposal_version_id IS NOT NULL AS has FROM projects WHERE id = ${projectId}`;
  const options = await loadOptions(tx, ["entities", "organizations", "users", "bankAccounts", "pos", "hrPeople"], { projectId });
  return { fin, contracts, budgets, budget, budgetLines, invoices, expenses, freePayments, invoicePayments, monthly, hasOffer: !!offer?.has, options };
}

export async function FinanceTab({ projectId, currency, data, canEdit, hrCosts }: {
  projectId: string; currency: string; data: Awaited<ReturnType<typeof loadProjectFinanceTab>>; canEdit: boolean;
  /** Montants RH (admin, direction, finance) ; sinon charge en mois-ETP seulement, coût RH non compté (confidentialité des salaires) */
  hrCosts: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const money = (v: unknown, ccy = currency) => fmt.number(Number(v), { style: "currency", currency: ccy });
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const today = await serverToday();
  const ctx = { project_id: projectId };
  const b = data.budget;
  const hr = data.fin.hrDetail;
  const budgetTotal = data.budgetLines.reduce((a, l) => a.plus(D(l.amount as string)), D(0));

  const invoiceTable = (direction: "client" | "fournisseur") => {
    const rows = data.invoices.filter((i) => i.direction === direction);
    if (rows.length === 0) return <p className="text-sm text-muted">{t("finance.invoices.empty")}</p>;
    return (
      <DataTable rows={rows} rowKey={(i) => String(i.id)} rowClassName={(i) => (i.status === "annulee" ? "opacity-50" : undefined)} columns={[
        { key: "num", header: t("fields.number"), render: (i) => <>
          {canEdit && i.status === "brouillon"
            ? <EditRecordTrigger kind="invoice" title={String(i.number)} initial={i} context={{ ...ctx, direction }} options={data.options}>{String(i.number)}</EditRecordTrigger>
            : <span className="font-medium">{String(i.number)}</span>}
          <span className="block text-xs text-muted">{String(i.org_name)}{i.po_ref ? ` · ${i.po_ref}` : direction === "fournisseur" && i.kind === "facture" ? "" : ""}
            {i.credited_number ? ` · ${t("finance.invoices.credit")} → ${i.credited_number}` : ""}</span>
          {i.draft_number ? <span className="block text-xs text-muted">{t("finance.invoices.draftRef", { ref: String(i.draft_number) })}</span>
            : i.status === "brouillon" && String(i.number).startsWith("PROV-") ? <span className="block text-xs text-muted">{t("finance.invoices.provisional")}</span> : null}
          <a href={`/finance/invoices/${i.id}`} className="block text-xs text-accent hover:underline">
            {Number(i.line_count) > 0 ? t("finance.invoices.lines.detail", { n: Number(i.line_count) }) : t("finance.invoices.lines.detailEmpty")}</a>
          {direction === "fournisseur" && !i.po_id && i.kind === "facture" ? <Badge tone="warn">{t("finance.invoices.outsidePo")}</Badge> : null}
          {i.kind === "avoir" ? <Badge tone="info">{t("enums.invoiceKind.avoir")}</Badge> : null}
        </> },
        { key: "date", header: t("fields.issue_date"), hideOnMobile: true, className: "whitespace-nowrap", render: (i) => <>{d(i.issue_date)}
          {i.due_date ? <span className={`block text-xs ${isoDay(i.due_date) < today && i.status === "validee" && invoiceOpen(i as unknown as FinInvoice).gt(0) ? "text-danger" : "text-muted"}`}>→ {d(i.due_date)}</span> : null}</> },
        { key: "ht", header: t("fields.amount_ht"), className: "whitespace-nowrap text-right", render: (i) => <>{money(i.amount_ht, String(i.currency))}
          {i.currency !== currency ? <span className="block text-xs text-muted">≈ {money(D(i.amount_ht as string).mul(i.fx_rate as string).toString())} ({Number(i.fx_rate)})</span> : null}</> },
        { key: "ttc", header: t("fields.amount_ttc"), hideOnMobile: true, className: "whitespace-nowrap text-right", render: (i) => money(i.amount_ttc, String(i.currency)) },
        { key: "open", header: t("finance.invoices.open"), className: "whitespace-nowrap text-right", render: (i) => {
          const open = invoiceOpen(i as unknown as FinInvoice);
          const pays = data.invoicePayments.filter((p) => p.invoice_id === i.id);
          return <>{i.status === "validee" && i.kind === "facture" ? money(open.toString(), String(i.currency)) : "—"}
            {pays.map((p) => (
              <span key={String(p.id)} className="flex items-center justify-end gap-1 text-xs text-muted">
                {canEdit
                  ? <EditRecordTrigger kind="payment" title={`${t("finance.payments.title")} — ${i.number}`} initial={p} options={data.options} className="hover:text-accent hover:underline">
                      {t("finance.payments.paidLine", { date: d(p.paid_on), amount: money(p.allocated, String(p.currency)) })}</EditRecordTrigger>
                  : t("finance.payments.paidLine", { date: d(p.paid_on), amount: money(p.allocated, String(p.currency)) })}
                {canEdit && !p.reconciled && <DeleteRow kind="payment" id={String(p.id)} />}
              </span>
            ))}</>;
        } },
        { key: "st", header: t("fields.status"), render: (i) => <StatusBadge kind="invoiceStatus" value={String(i.status)} /> },
        { key: "act", header: "", className: "text-right", render: (i) => {
          if (!canEdit) return i.document_id ? <a href={`/documents/${i.document_id}`} className="text-xs text-accent">{t("finance.invoices.original")}</a> : null;
          const open = invoiceOpen(i as unknown as FinInvoice);
          const free = data.freePayments.filter((p) => p.org_id === i.org_id && p.currency === i.currency && p.direction === (direction === "client" ? "encaissement" : "decaissement"))
            .map((p) => ({ value: String(p.id), label: `${d(p.paid_on)} — ${money(p.free, String(p.currency))}` }));
          return (
            <span className="inline-flex flex-wrap items-center justify-end gap-1">
              {i.status === "validee" && i.kind === "facture" && open.gt(0) && <PayInvoiceButton invoiceId={String(i.id)} open={open.toFixed(2)} currency={String(i.currency)} bankAccounts={data.options.bankAccounts ?? []} payments={free} />}
              {i.status === "validee" && i.kind === "facture" && (
                <CreateRecordButton kind="invoice" title={`${t("finance.invoices.credit")} — ${i.number}`} label={t("finance.invoices.credit")} size="sm" variant="ghost"
                  context={{ ...ctx, direction, kind: "avoir", credited_invoice_id: String(i.id), org_id: String(i.org_id), currency: String(i.currency) }} options={data.options}
                  omit={["po_id"]} />
              )}
              <InvoiceActions id={String(i.id)} status={String(i.status)} deletable />
            </span>
          );
        } },
      ]} />
    );
  };

  return (
    <div className="space-y-6">
      <FinanceKpis fin={data.fin} currency={currency} />

      <section id="contrats" className="scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("finance.contracts")}</h2>
          {canEdit && <CreateRecordButton kind="contract" title={t("finance.newContract")} label={t("finance.newContract")} size="sm" variant="outline" context={ctx} options={data.options} defaults={{ currency }} />}
        </div>
        {data.contracts.length === 0 ? <p className="text-sm text-muted">{t("finance.contractsEmpty")}</p> : (
          <DataTable rows={data.contracts} rowKey={(c) => String(c.id)} columns={[
            { key: "ref", header: t("fields.reference"), render: (c) => <>
              {canEdit ? <EditRecordTrigger kind="contract" title={String(c.reference)} initial={c} context={ctx} options={data.options}>{String(c.reference)}</EditRecordTrigger> : String(c.reference)}
              <span className="block text-xs text-muted">{t(`enums.contractKind.${c.kind}`)}{c.client_name ? ` · ${c.client_name}` : ""}{c.title ? ` · ${c.title}` : ""}</span></> },
            { key: "date", header: t("fields.signed_on"), hideOnMobile: true, render: (c) => d(c.signed_on) },
            { key: "amt", header: t("fields.amount_ht"), className: "whitespace-nowrap text-right", render: (c) => <>{money(c.amount_ht, String(c.currency))}
              {c.currency !== currency ? <span className="block text-xs text-muted">≈ {money(c.amount_project)} ({Number(c.fx_rate)} · {String(c.fx_source ?? "")})</span> : null}</> },
          ]} />
        )}
      </section>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("finance.budget.title")}</h2>
          {canEdit && <BudgetButtons projectId={projectId} hasBudget={data.budgets.length > 0} hasOffer={data.hasOffer} />}
        </div>
        {!b ? <EmptyState title={t("finance.budget.empty")} /> : (
          <Card>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {data.budgets.map((x) => (
                <a key={String(x.id)} href={`?tab=finances&budget=${x.id}`} aria-current={x.id === b.id ? "true" : undefined}
                  className={`rounded-full border px-2.5 py-1 text-xs ${x.id === b.id ? "border-accent bg-accent/10" : "border-border hover:bg-surface-2"}`}>
                  {t("finance.budget.revision", { n: Number(x.revision_no) })} · {t(`enums.budgetStatus.${x.status}`)}
                </a>
              ))}
            </div>
            {b.status === "valide" && <p className="mb-2 text-xs text-muted">✓ {String(b.validator ?? "")} · {d(b.validated_at)}{b.reason ? ` — ${b.reason}` : ""}</p>}
            {data.budgetLines.length > 0 && (
              <DataTable rows={data.budgetLines} rowKey={(l) => String(l.id)} columns={[
                { key: "cat", header: t("fields.category"), render: (l) => t(`enums.budgetCategory.${l.category}`) },
                { key: "label", header: t("fields.label"), render: (l) => canEdit && b.status === "brouillon"
                  ? <EditRecordTrigger kind="budgetLine" title={String(l.label)} initial={l} context={{ budget_id: String(b.id) }}>{String(l.label)}</EditRecordTrigger> : String(l.label) },
                { key: "month", header: t("fields.month"), hideOnMobile: true, render: (l) => (l.month ? fmt.dateTime(new Date(String(l.month)), { month: "short", year: "numeric" }) : "—") },
                { key: "amt", header: t("fields.amount"), className: "whitespace-nowrap text-right", render: (l) => money(l.amount) },
                { key: "del", header: "", render: (l) => canEdit && b.status === "brouillon" ? <DeleteRow kind="budgetLine" id={String(l.id)} /> : null },
              ]} />
            )}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{t("finance.budget.total")} : <strong>{money(budgetTotal.toString())}</strong></span>
              {canEdit && b.status === "brouillon" && <span className="flex flex-wrap gap-2">
                <CreateRecordButton kind="budgetLine" title={t("finance.budget.addLine")} label={t("finance.budget.addLine")} size="sm" variant="outline" context={{ budget_id: String(b.id) }} />
                <ValidateBudget budgetId={String(b.id)} />
              </span>}
            </div>
          </Card>
        )}
        <h3 className="mb-2 mt-4 text-sm font-semibold">{t("finance.budget.monthly")}</h3>
        {data.monthly.length === 0 ? <p className="text-sm text-muted">{t("finance.budget.monthlyEmpty")}</p> : (
          <DataTable rows={data.monthly} rowKey={(m) => m.month} columns={[
            { key: "m", header: t("fields.month"), render: (m) => m.month },
            { key: "p", header: t("finance.budget.planned"), className: "text-right", render: (m) => money(m.planned) },
            { key: "c", header: t("finance.budget.committed"), className: "text-right", render: (m) => money(m.committed) },
            { key: "a", header: t("finance.budget.actual"), className: "text-right", render: (m) => money(m.actual) },
            { key: "v", header: t("finance.budget.variance"), className: "text-right", render: (m) => {
              const v = D(m.planned).minus(m.actual);
              return <span className={v.isNegative() ? "text-danger" : undefined}>{money(v.toString())}</span>;
            } },
          ]} />
        )}
      </section>

      {(["client", "fournisseur"] as const).map((dir) => (
        <section key={dir}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t(dir === "client" ? "finance.invoices.client" : "finance.invoices.supplier")}</h2>
            {canEdit && <CreateRecordButton kind="invoice" size="sm" variant="outline" options={data.options} defaults={{ currency }}
              title={t(dir === "client" ? "finance.invoices.newClient" : "finance.invoices.newSupplier")} label={t(dir === "client" ? "finance.invoices.newClient" : "finance.invoices.newSupplier")}
              context={{ ...ctx, direction: dir, kind: "facture" }} omit={dir === "client" ? ["po_id"] : []} />}
          </div>
          {invoiceTable(dir)}
        </section>
      ))}

      {hr && (hr.fte.gt(0) || hr.committed.gt(0) || hr.excluded.gt(0) || hr.unpriced > 0 || hr.missingFx.length > 0) && (
        <section id="couts-rh">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t("hr.project.title")}</h2>
            <a href="/resources?tab=hr" className="text-xs text-accent hover:underline">{t("hr.title")} →</a>
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {hrCosts && ([[t("hr.project.committed"), hr.committed], [t("hr.project.incurred"), hr.incurred], [t("hr.project.excluded"), hr.excluded]] as const).map(([k, v]) => (
              <div key={k} className="rounded-lg border border-border bg-surface p-3"><dt className="text-xs text-muted">{k}</dt><dd className="font-semibold">{money(v.toString())}</dd></div>
            ))}
            {([[t("hr.project.fte"), hr.fte], [t("hr.project.fteIncurred"), hr.fteIncurred]] as const).map(([k, v]) => (
              <div key={k} className="rounded-lg border border-border bg-surface p-3"><dt className="text-xs text-muted">{k}</dt><dd className="font-semibold">{fmt.number(v.toNumber(), { maximumFractionDigits: 2 })}</dd></div>
            ))}
          </dl>
          <p className="mt-1 text-xs text-muted">{t(hrCosts ? "hr.project.hint" : "hr.project.hintNoCost")}</p>
          {hrCosts && hr.unpriced > 0 && <p className="mt-1 text-xs text-danger">{t("hr.project.unpriced", { n: hr.unpriced })}</p>}
          {hrCosts && hr.missingFx.length > 0 && <p className="mt-1 text-xs text-danger">{t("hr.project.missingFx", { pairs: hr.missingFx.join(", ") })}</p>}
        </section>
      )}

      <section id="notes-de-frais" className="scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("finance.expenses.title")}</h2>
          {canEdit && <CreateRecordButton kind="expense" title={t("finance.expenses.new")} label={t("finance.expenses.new")} size="sm" variant="outline" context={ctx} options={data.options} defaults={{ currency }} />}
        </div>
        {data.expenses.length === 0 ? <p className="text-sm text-muted">{t("finance.expenses.empty")}</p> : (
          <DataTable rows={data.expenses} rowKey={(e) => String(e.id)} columns={[
            { key: "date", header: t("fields.spent_on"), className: "whitespace-nowrap", render: (e) => d(e.spent_on) },
            { key: "label", header: t("fields.label"), render: (e) => <>{canEdit && e.status === "soumise"
              ? <EditRecordTrigger kind="expense" title={String(e.label)} initial={e} context={ctx} options={data.options}>{String(e.label)}</EditRecordTrigger> : String(e.label)}
              {" "}<Link href={`/finance/expenses/${e.id}`} className="text-xs text-accent hover:underline" aria-label={t("expenseDash.openSheet", { label: String(e.label) })}>{t("expenseDash.sheet")}</Link>
              <span className="block text-xs text-muted">{t(`enums.expenseCategory.${e.category}`)}{e.employee ? ` · ${e.employee}` : ""}</span></> },
            { key: "amt", header: t("fields.amount_ttc"), className: "whitespace-nowrap text-right", render: (e) => money(e.amount_ttc, String(e.currency)) },
            { key: "st", header: t("fields.status"), render: (e) => <StatusBadge kind="expenseStatus" value={String(e.status)} /> },
            { key: "act", header: "", className: "text-right", render: (e) => canEdit ? <span className="inline-flex items-center gap-1"><ExpenseActions id={String(e.id)} status={String(e.status)} />
              {e.status === "soumise" && <DeleteRow kind="expense" id={String(e.id)} />}</span> : null },
          ]} />
        )}
      </section>
    </div>
  );
}

