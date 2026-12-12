"use client";
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { ActionError, useRun } from "@/components/actions/use-run";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import { applyComparisonToComplianceAction, createConsultationAction, selectQuoteForRequirementAction, generateTechnicalComplianceAction, orderFromQuoteAction, setComplianceStatusAction } from "@/lib/actions/tender";
import { COMPLIANCE_STATUSES } from "@/lib/domain/tender";
import { submitKeepingValues } from "@/lib/form";

export function ComplianceStatusSelect({ id, status, label, disabled }: { id: string; status: string; label: string; disabled?: boolean }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-col">
      <Select aria-label={label} className="h-8 w-36" value={status} disabled={disabled || pending}
        onChange={(e) => run(() => setComplianceStatusAction(id, e.target.value))}>
        {COMPLIANCE_STATUSES.map((s) => <option key={s} value={s}>{t(`enums.complianceStatus.${s}`)}</option>)}
      </Select>
      <ActionError state={state} />
    </span>
  );
}

export function GenerateComplianceButton({ oppId, pending: todo }: { oppId: string; pending: number }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending || todo === 0} onClick={() => run(() => generateTechnicalComplianceAction(oppId))}>
        {t("business.compliance.generate", { n: todo })}</Button>
      <ActionError state={state} />
    </span>
  );
}

/** Consultation multi-fournisseurs depuis un besoin (lot) : un envoi, plusieurs fournisseurs suivis séparément. */
export function ConsultationPanel({ oppId, lots, suppliers, defaultTitle }: {
  oppId: string; lots: string[]; suppliers: { value: string; label: string }[]; defaultTitle: string;
}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [state, action, pending] = useActionState(createConsultationAction.bind(null, oppId), undefined);
  const shown = suppliers.filter((s) => s.label.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>{t("business.consult.button")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("business.consult.button")}>
        {state?.ok ? <Alert tone="ok">{t("business.consult.done")}</Alert> : (
          <form onSubmit={submitKeepingValues(action)} className="space-y-3">
            {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
            <label className="block space-y-1 text-sm"><span className="font-medium">{t("fields.title")} *</span>
              <Input id="consult-title" name="title" required maxLength={300} defaultValue={defaultTitle} /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-sm"><span className="font-medium">{t("fields.lot")}</span>
                <Select id="consult-lot" name="lot" defaultValue={lots[0] ?? ""}>
                  <option value="">{t("business.consult.allLots")}</option>{lots.map((l) => <option key={l} value={l}>{l}</option>)}</Select></label>
              <label className="block space-y-1 text-sm"><span className="font-medium">{t("fields.due_date")}</span>
                <Input id="consult-due" name="due_date" type="date" /></label>
            </div>
            <label className="block space-y-1 text-sm"><span className="font-medium">{t("fields.conditions")}</span>
              <Textarea id="consult-conditions" name="conditions" rows={3} maxLength={5000} /></label>
            <fieldset>
              <legend className="mb-1 text-sm font-medium">{t("business.consult.suppliers")} *</legend>
              <Input aria-label={t("business.consult.filter")} placeholder={t("business.consult.filter")} value={filter} onChange={(e) => setFilter(e.target.value)} className="mb-2" />
              <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                {suppliers.length === 0 ? <p className="text-sm text-muted">{t("business.consult.noSupplier")}</p> : suppliers.map((s) => (
                  <label key={s.value} className={`flex items-center gap-2 text-sm ${shown.includes(s) ? "" : "hidden"}`}>
                    <input type="checkbox" name="suppliers" value={s.value} />{s.label}</label>
                ))}
              </div>
            </fieldset>
            <Button type="submit" disabled={pending}>{t("business.consult.create")}</Button>
          </form>
        )}
      </SidePanel>
    </>
  );
}

/** Conversion sans ressaisie : devis validé → bon de commande (ouvre la fiche créée). */
export function OrderFromQuoteButton({ quoteId, supplier }: { quoteId: string; supplier: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const href = state?.ok ? state.data?.href : undefined;
  return (
    <span className="inline-flex items-center gap-2">
      {href ? <a href={href} className="text-sm text-accent hover:underline">{t("business.toOrder.open")}</a>
        : <Button size="sm" variant="outline" disabled={pending} aria-label={t("business.toOrder.aria", { supplier })}
          onClick={() => run(() => orderFromQuoteAction(quoteId))}>{t("business.toOrder.button")}</Button>}
      <ActionError state={state} />
    </span>
  );
}

/** Reprend dans la matrice la réponse et la conformité déclarée de l'offre retenue au comparatif (exigences « à vérifier »). */
export function ApplyComparisonButton({ oppId, n }: { oppId: string; n: number }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending || n === 0} onClick={() => run(() => applyComparisonToComplianceAction(oppId))}>
        {t("business.compliance.fromComparison", { n })}</Button>
      <ActionError state={state} />
    </span>
  );
}

/** Audit 2026-12 : retenir explicitement un fournisseur pour un besoin (ou retirer la décision). */
export function SelectQuoteButton({ requirementId, quoteId, selected, label }: { requirementId: string; quoteId: string; selected: boolean; label: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-col items-end">
      <Button size="sm" variant={selected ? "outline" : "ghost"} aria-label={label} aria-pressed={selected} disabled={pending} data-select-quote={selected ? "retenu" : "non"}
        onClick={() => run(() => selectQuoteForRequirementAction(requirementId, selected ? null : quoteId))}>
        {t(selected ? "business.compare.unselect" : "business.compare.select")}</Button>
      <ActionError state={state} />
    </span>
  );
}
