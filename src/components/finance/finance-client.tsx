"use client";

import { ActionError, DeleteButton, useRun } from "@/components/actions/use-run";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import type { Option } from "@/components/records/record-form";
import {
  allocatePaymentAction, closeMonthAction, invoiceToPayrollAction, invoiceLinesFromPoAction, createBudgetAction, deleteFinanceRowAction, importBankStatementAction, reconcileAction,
  recordInvoicePaymentAction, setExpenseStatusAction, setInvoiceStatusAction, setPoStatusAction, setVatRecoveryAction, setVatRecoveryBulkAction, prefillPayrollLinesAction, setInvoicePersonAction, validateBudgetAction,
  removeExpenseReceiptAction, uploadExpenseReceiptAction,
} from "@/lib/actions/finance";
import type { ActionState } from "@/lib/actions/result";
import { PAYMENT_METHODS, VAT_RECOVERY_STATUSES, type VatRecoveryStatus } from "@/lib/domain/finance";
import { localIsoDay } from "@/lib/domain/today";

function InlineErr({ state }: { state: ActionState }) {
  const t = useTranslations();
  return state?.error ? <span className="text-xs text-danger" role="alert">{t(state.error)}</span> : null;
}

/** Boutons d'action simples (statut, suppression) avec erreur en ligne. */
export function ActionButtons({ items }: { items: { label: string; action: () => Promise<ActionState>; variant?: "outline" | "ghost" | "accent"; confirm?: string }[] }) {
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {items.map((i) => (
        <Button key={i.label} size="sm" variant={i.variant ?? "ghost"} disabled={pending}
          onClick={() => { if (!i.confirm || confirm(i.confirm)) run(i.action); }}>{i.label}</Button>
      ))}
      <InlineErr state={state} />
    </span>
  );
}

export function PoActions({ id, status, canApprove, canSend }: { id: string; status: string; canApprove: boolean; canSend: boolean }) {
  const t = useTranslations("finance.po");
  const tc = useTranslations("common");
  const items: Parameters<typeof ActionButtons>[0]["items"] = [];
  if (status === "demande" && canApprove) items.push({ label: t("approve"), action: () => setPoStatusAction(id, "approuvee"), variant: "outline" });
  if (status === "approuvee" && canSend) items.push({ label: t("send"), action: () => setPoStatusAction(id, "envoyee"), variant: "outline" });
  if (status === "approuvee") items.push({ label: t("backToRequest"), action: () => setPoStatusAction(id, "demande") });
  if (["demande", "approuvee", "envoyee"].includes(status)) items.push({ label: t("cancel"), action: () => setPoStatusAction(id, "annulee"), confirm: tc("confirmDelete") });
  if (status === "demande") items.push({ label: tc("delete"), action: () => deleteFinanceRowAction("purchaseOrder", id), confirm: tc("confirmDelete") });
  return items.length ? <ActionButtons items={items} /> : null;
}

export function DeleteRow({ kind, id }: { kind: Parameters<typeof deleteFinanceRowAction>[0]; id: string }) {
  return <DeleteButton action={() => deleteFinanceRowAction(kind, id)} errorFirst />;
}

export function InvoiceActions({ id, status, deletable }: { id: string; status: string; deletable: boolean }) {
  const t = useTranslations("finance.invoices");
  const tc = useTranslations("common");
  const items: Parameters<typeof ActionButtons>[0]["items"] = [];
  if (status === "brouillon") items.push({ label: t("validate"), action: () => setInvoiceStatusAction(id, "validee"), variant: "outline" });
  if (status === "validee") items.push({ label: t("cancel"), action: () => setInvoiceStatusAction(id, "annulee"), confirm: tc("confirmDelete") });
  if (deletable && status === "brouillon") items.push({ label: tc("delete"), action: () => deleteFinanceRowAction("invoice", id), confirm: tc("confirmDelete") });
  return <ActionButtons items={items} />;
}

/** Facture fournisseur liée à une commande : reprise des lignes reçues non facturées. */
export function LinesFromPo({ invoiceId }: { invoiceId: string }) {
  const t = useTranslations("finance.invoices.lines");
  return <ActionButtons items={[{ label: t("fromPo"), action: () => invoiceLinesFromPoAction(invoiceId), variant: "outline" }]} />;
}

export function ExpenseActions({ id, status }: { id: string; status: string }) {
  const t = useTranslations("finance.expenses");
  const items: Parameters<typeof ActionButtons>[0]["items"] = [];
  if (status === "soumise") items.push({ label: t("approve"), action: () => setExpenseStatusAction(id, "approuvee"), variant: "outline" }, { label: t("reject"), action: () => setExpenseStatusAction(id, "rejetee") });
  if (status === "approuvee") items.push({ label: t("reimburse"), action: () => setExpenseStatusAction(id, "remboursee"), variant: "outline" });
  return items.length ? <ActionButtons items={items} /> : null;
}

/** Paiement total ou partiel d'une facture (montant pré-rempli avec le reste dû). */
export function PayInvoiceButton({ invoiceId, open, currency, bankAccounts, payments }: {
  invoiceId: string; open: string; currency: string; bankAccounts: Option[]; payments: Option[];
}) {
  const t = useTranslations();
  const [show, setShow] = useState(false);
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [form, setForm] = useState({ amount: open, paid_on: localIsoDay(), method: "virement", reference: "", bank_account_id: "", payment_id: "" });
  const { pending, state, run } = useRun();
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setShow(true)}>{t("finance.invoices.pay")}</Button>
      <SidePanel open={show} onClose={() => setShow(false)} title={t("finance.invoices.pay")}>
        <form className="space-y-3 text-sm" onSubmit={(e) => {
          e.preventDefault();
          run(() => mode === "new"
            ? recordInvoicePaymentAction(invoiceId, { ...form, method: form.method as (typeof PAYMENT_METHODS)[number] })
            : allocatePaymentAction(form.payment_id, invoiceId, form.amount), () => setShow(false));
        }}>
          {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
          {payments.length > 0 && (
            <div className="flex gap-3">
              <label className="flex items-center gap-1"><input type="radio" checked={mode === "new"} onChange={() => setMode("new")} />{t("finance.payments.save")}</label>
              <label className="flex items-center gap-1"><input type="radio" checked={mode === "existing"} onChange={() => setMode("existing")} />{t("finance.invoices.allocate")}</label>
            </div>
          )}
          {mode === "existing" && (
            <label className="block space-y-1"><span className="font-medium">{t("finance.payments.title")} *</span>
              <Select required value={form.payment_id} onChange={(e) => setForm({ ...form, payment_id: e.target.value })}>
                <option value="">—</option>{payments.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </Select></label>
          )}
          <label className="block space-y-1"><span className="font-medium">{t("finance.payments.amount")} ({currency}) *</span>
            <Input required inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
          {mode === "new" && (
            <>
              <label className="block space-y-1"><span className="font-medium">{t("fields.paid_on")} *</span>
                <Input type="date" required value={form.paid_on} onChange={(e) => setForm({ ...form, paid_on: e.target.value })} /></label>
              <label className="block space-y-1"><span className="font-medium">{t("fields.method")}</span>
                <Select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
                  {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{t(`enums.paymentMethod.${m}`)}</option>)}
                </Select></label>
              <label className="block space-y-1"><span className="font-medium">{t("fields.reference")}</span>
                <Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></label>
              {bankAccounts.length > 0 && (
                <label className="block space-y-1"><span className="font-medium">{t("fields.bank_account_id")}</span>
                  <Select value={form.bank_account_id} onChange={(e) => setForm({ ...form, bank_account_id: e.target.value })}>
                    <option value="">—</option>{bankAccounts.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
                  </Select></label>
              )}
            </>
          )}
          <Button type="submit" disabled={pending}>{t("common.save")}</Button>
        </form>
      </SidePanel>
    </>
  );
}

export function BudgetButtons({ projectId, hasBudget, hasOffer }: { projectId: string; hasBudget: boolean; hasOffer: boolean }) {
  const t = useTranslations("finance.budget");
  const items: Parameters<typeof ActionButtons>[0]["items"] = [];
  if (hasOffer) items.push({ label: t("fromOffer"), action: () => createBudgetAction(projectId, "offer"), variant: "outline" });
  if (hasBudget) items.push({ label: t("copy"), action: () => createBudgetAction(projectId, "copy"), variant: "outline" });
  items.push({ label: t("create"), action: () => createBudgetAction(projectId, "empty"), variant: "outline" });
  return <ActionButtons items={items} />;
}

export function ValidateBudget({ budgetId }: { budgetId: string }) {
  const t = useTranslations("finance.budget");
  const [reason, setReason] = useState("");
  const { pending, state, run } = useRun();
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); run(() => validateBudgetAction(budgetId, reason)); }}>
      <Input className="h-8 w-56" placeholder={t("reason")} aria-label={t("reason")} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
      <Button type="submit" size="sm" variant="accent" disabled={pending}>{t("validate")}</Button>
      <InlineErr state={state} />
    </form>
  );
}

export function BankImport({ accountId }: { accountId: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); run(() => importBankStatementAction(accountId, fd)); }}>
      <Input type="file" name="file" required accept=".csv,.xlsx" className="h-9 max-w-64" aria-label={t("finance.bank.import")} />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>{t("finance.bank.import")}</Button>
      {state?.ok && <span role="status" className="text-xs text-muted">{t("finance.bank.imported", { inserted: Number(state.data?.inserted), duplicates: Number(state.data?.duplicates), errors: Number(state.data?.errors) })}</span>}
      <InlineErr state={state} />
    </form>
  );
}

export function Reconcile({ transactionId, paymentId, label }: { transactionId: string; paymentId: string | null; label: string }) {
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant={paymentId ? "outline" : "ghost"} disabled={pending} onClick={() => run(() => reconcileAction(transactionId, paymentId))}>{label}</Button>
      <InlineErr state={state} />
    </span>
  );
}

export function CloseMonth({ entities }: { entities: Option[] }) {
  const t = useTranslations("finance.close");
  const tc = useTranslations("common");
  const [entity, setEntity] = useState(entities[0]?.value ?? "");
  const [month, setMonth] = useState("");
  const { pending, state, run } = useRun();
  return (
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); if (confirm(t("confirm"))) run(() => closeMonthAction(entity, month)); }}>
      <Select aria-label={tc("entity")} value={entity} onChange={(e) => setEntity(e.target.value)} className="h-9 w-56">
        {entities.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
      </Select>
      <label className="space-y-1"><span className="block text-xs text-muted">{t("month")}</span>
        <Input type="month" required value={month} onChange={(e) => setMonth(e.target.value)} className="h-9" /></label>
      <Button type="submit" size="sm" disabled={pending || !entity}>{t("submit")}</Button>
      <InlineErr state={state} />
    </form>
  );
}

export function CopyText({ text, label }: { text: string; label: string }) {
  const t = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <details>
      <summary className="cursor-pointer text-xs text-accent">{label}</summary>
      <Textarea readOnly value={text} rows={9} className="mt-2 font-mono text-xs" aria-label={label} />
      <Button size="sm" variant="outline" className="mt-1" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); }}>{copied ? t("copied") : t("copy")}</Button>
    </details>
  );
}

/** Suivi de la TVA récupérable d'une facture fournisseur : statut, période de déclaration, date de récupération. */
export function VatRecoveryEditor({ invoiceId, label, status, period, recoveredOn, notes }: {
  invoiceId: string; label: string; status: VatRecoveryStatus; period: string | null; recoveredOn: string | null; notes: string | null;
}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<VatRecoveryStatus>(status);
  const [per, setPer] = useState(period ?? "");
  const [rec, setRec] = useState(recoveredOn ?? "");
  const [note, setNote] = useState(notes ?? "");
  const { pending, state, run } = useRun();
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{t("finance.vat.update")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={`${t("finance.vat.title")} — ${label}`}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => setVatRecoveryAction(invoiceId, { status: st, declared_period: per, recovered_on: rec, notes: note }), () => setOpen(false)); }}>
          {state?.error ? <Alert tone="danger">{t(state.error)}</Alert> : null}
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("fields.status")} *</span>
            <Select value={st} onChange={(e) => setSt(e.target.value as VatRecoveryStatus)}>
              {VAT_RECOVERY_STATUSES.map((s) => <option key={s} value={s}>{t(`enums.vatRecovery.${s}`)}</option>)}
            </Select>
          </label>
          {(st === "declaree" || st === "recuperee") && (
            <label className="block space-y-1 text-sm">
              <span className="font-medium">{t("finance.vat.period")}{st === "declaree" ? " *" : ""}</span>
              <Input type="month" value={per} onChange={(e) => setPer(e.target.value)} required={st === "declaree"} />
            </label>
          )}
          {st === "recuperee" && (
            <label className="block space-y-1 text-sm">
              <span className="font-medium">{t("finance.vat.recoveredOn")} *</span>
              <Input type="date" value={rec} onChange={(e) => setRec(e.target.value)} required />
            </label>
          )}
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("fields.notes")}</span>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={3} />
          </label>
          <Button type="submit" disabled={pending}>{t("common.save")}</Button>
        </form>
      </SidePanel>
    </>
  );
}

/** Facture fournisseur saisie à tort pour la paie → versement de paie (confirmation explicite). */
export function InvoiceToPayroll({ invoiceId, number, after }: { invoiceId: string; number: string; after?: string }) {
  const t = useTranslations("finance.payroll");
  const router = useRouter();
  return <ActionButtons items={[{ label: t("requalify"), variant: "outline", confirm: t("requalifyConfirm", { number }),
    action: async () => { const r = await invoiceToPayrollAction(invoiceId); if (r?.ok && after) router.push(after); return r; } }]} />;
}

/**
 * Barre d'actions groupées du suivi de TVA : les cases « ids » du tableau sont rattachées à ce formulaire (attribut form),
 * puis déclarées sur une période, marquées récupérées à une date, écartées ou remises « à récupérer ».
 */
export function VatBulkBar({ formId }: { formId: string }) {
  const t = useTranslations();
  const [st, setSt] = useState<VatRecoveryStatus>("declaree");
  const [per, setPer] = useState("");
  const [rec, setRec] = useState("");
  const [n, setN] = useState(0);
  const { pending, state, run } = useRun();
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>(`input[form="${formId}"][name="ids"]`)];
  const count = () => setN(boxes().filter((b) => b.checked).length);
  // Les cases du tableau sont hors du formulaire (attribut form) : leurs changements remontent au document, pas au formulaire
  useEffect(() => {
    const onChange = (e: Event) => { if ((e.target as HTMLInputElement)?.getAttribute?.("form") === formId) count(); };
    document.addEventListener("change", onChange);
    return () => document.removeEventListener("change", onChange);
  });
  return (
    <form id={formId} className="mb-3 flex flex-wrap items-end gap-2 rounded-xl border border-border bg-surface-2 p-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const ids = new FormData(e.currentTarget).getAll("ids").map(String);
        run(() => setVatRecoveryBulkAction(ids, { status: st, declared_period: per, recovered_on: rec }), () => { for (const b of boxes()) b.checked = false; setN(0); });
      }}>
      <label className="flex items-center gap-2">
        <input type="checkbox" aria-label={t("finance.vat.selectAll")} className="h-4 w-4"
          onChange={(e) => { for (const b of boxes()) b.checked = e.currentTarget.checked; count(); }} />
        <span>{t("finance.vat.selected", { n })}</span>
      </label>
      <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.vat.bulkStatus")}</span>
        <Select value={st} onChange={(e) => setSt(e.target.value as VatRecoveryStatus)} className="h-9">
          {VAT_RECOVERY_STATUSES.map((s) => <option key={s} value={s}>{t(`enums.vatRecovery.${s}`)}</option>)}
        </Select></label>
      {(st === "declaree" || st === "recuperee") && (
        <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.vat.period")}{st === "declaree" ? " *" : ""}</span>
          <Input type="month" value={per} onChange={(e) => setPer(e.target.value)} required={st === "declaree"} className="h-9" /></label>
      )}
      {st === "recuperee" && (
        <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.vat.recoveredOn")} *</span>
          <Input type="date" value={rec} onChange={(e) => setRec(e.target.value)} required className="h-9" /></label>
      )}
      <Button type="submit" size="sm" disabled={pending || n === 0}>{t("finance.vat.apply", { n })}</Button>
      <InlineErr state={state} />
    </form>
  );
}

/** Préremplit le détail d'une paie depuis les coûts mensuels RH des salariés de l'entité. */
export function PrefillPayrollLines({ runId }: { runId: string }) {
  const t = useTranslations("finance.payroll.lines");
  return <ActionButtons items={[{ label: t("prefill"), action: () => prefillPayrollLinesAction(runId), variant: "outline" }]} />;
}

/** Intervenant externe (consultant, sous-traitant) rémunéré par une facture fournisseur : rattachement modifiable même facture validée. */
export function InvoicePersonPicker({ invoiceId, personId, options }: { invoiceId: string; personId: string | null; options: Option[] }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted">{t("finance.payroll.consultants.person")}</span>
      <Select defaultValue={personId ?? ""} disabled={pending} className="h-9 max-w-xs"
        onChange={(e) => run(() => setInvoicePersonAction(invoiceId, e.target.value || null))}>
        <option value="">{t("finance.payroll.consultants.none")}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
      <InlineErr state={state} />
    </label>
  );
}

/**
 * Justificatif d'une note de frais (2026-12-11) : aperçu (photo) ou lien (PDF), ajout / remplacement par fichier ou appareil photo,
 * retrait tant que la note est soumise. Les droits et l'état de la note sont revérifiés côté serveur.
 */
export function ExpenseReceipt({ expenseId, status, doc, canEdit }: {
  expenseId: string; status: string; canEdit: boolean;
  doc: { id: string; filename: string; mime: string; size: number } | null;
}) {
  const t = useTranslations("finance.receipt");
  const { pending, state, run } = useRun();
  const formRef = useRef<HTMLFormElement>(null);
  const editable = canEdit && status !== "rejetee" && !(status === "remboursee" && doc);
  const image = doc && doc.mime.startsWith("image/");
  return (
    <div className="space-y-3 text-sm">
      {doc ? (
        <div className="flex flex-wrap items-start gap-4">
          {image && <a href={`/documents/${doc.id}`} className="block shrink-0" title={t("download")}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/documents/${doc.id}?inline=1`} alt={t("preview", { name: doc.filename })} className="h-40 max-w-56 rounded-md border border-border object-contain" />
          </a>}
          <div className="space-y-1">
            <a href={`/documents/${doc.id}`} className="font-medium text-accent hover:underline">{doc.filename}</a>
            <p className="text-xs text-muted">{t(image ? "kindImage" : "kindPdf")} · {t("size", { kb: Math.max(1, Math.round(doc.size / 1024)) })}</p>
            {canEdit && status === "soumise" && (
              <button type="button" disabled={pending} className="text-xs text-danger hover:underline" onClick={() => run(() => removeExpenseReceiptAction(expenseId))}>{t("remove")}</button>
            )}
          </div>
        </div>
      ) : <p className="text-muted">{t("missing")}</p>}
      {editable && (
        <form ref={formRef} className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
          e.preventDefault(); const fd = new FormData(e.currentTarget);
          run(() => uploadExpenseReceiptAction(expenseId, fd), () => formRef.current?.reset());
        }}>
          <Input type="file" name="file" accept="application/pdf,image/jpeg,image/png,image/webp" required className="h-9 max-w-72" aria-label={t("file")} />
          <Button type="submit" size="sm" variant="outline" disabled={pending}>{pending ? t("sending") : t(doc ? "replace" : "add")}</Button>
          <span className="text-xs text-muted">{t("hint")}</span>
        </form>
      )}
      <ActionError state={state} />
    </div>
  );
}
