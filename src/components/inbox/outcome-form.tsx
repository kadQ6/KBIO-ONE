"use client";
import Link from "next/link";
import { useActionState, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/field";
import type { Option } from "@/components/records/record-form";
import { convertInboxItemAction } from "@/lib/actions/inbox";
import { submitKeepingValues } from "@/lib/form";

import { INBOX_OUTCOMES as OUTCOMES, INBOX_NEW as NEW, type InboxOutcome as Outcome } from "@/lib/domain/inbox";
const lbl = "block space-y-1 text-sm";

/**
 * K'Inbox › issue (2026-12-11) : l'issue proposée est présélectionnée, les champs sont préremplis depuis l'extraction ;
 * rien n'est créé sans clic « Créer » (validation utilisateur). Issues indisponibles pour le rôle : désactivées.
 */
export function OutcomeForm({ itemId, proposed, allowed, defaults, options }: {
  itemId: string; proposed: Outcome; allowed: Outcome[];
  defaults: Record<string, string | null>;
  options: { projects: Option[]; organizations: Option[]; suppliers: Option[]; entities: Option[]; opportunities: Option[]; equipment: Option[] };
}) {
  const t = useTranslations();
  const [kind, setKind] = useState<Outcome>(allowed.includes(proposed) ? proposed : allowed[0] ?? proposed);
  const [state, action, pending] = useActionState(convertInboxItemAction.bind(null, itemId, kind), undefined);
  // Audit 2026-12 : un jeton par formulaire affiché ; un double envoi du même formulaire n'est enregistré qu'une fois
  const [token] = useState(() => crypto.randomUUID());
  const err = (n: string) => state?.fieldErrors?.[n] ? <span className="text-xs text-danger">{t("errors.validation")}</span> : null;
  const text = (name: string, required = false, type = "text") => (
    <label className={lbl}><span className="font-medium">{t(`inbox.outcome.f.${name}`)}{required ? " *" : ""}</span>
      <Input id={`outcome-${name}`} name={name} type={type} required={required} defaultValue={defaults[name] ?? ""} />{err(name)}</label>
  );
  // 2026-12-19 : fournisseur, client ou opportunité absents de la liste ⇒ « + Nouveau… » et saisie libre, créés à la validation
  const [isNew, setIsNew] = useState<Record<string, boolean>>(() => Object.fromEntries(
    ["supplier_org_id", "org_id", "client_org_id", "opportunity_id"].map((n) => [n, defaults[n] === NEW])));
  const selNew = (name: string, opts: Option[], newField: string, required = false, extra?: ReactNode) => (
    <div className="space-y-2">
      <label className={lbl}><span className="font-medium">{t(`inbox.outcome.f.${name}`)}{required ? " *" : ""}</span>
        <Select id={`outcome-${name}`} name={name} required={required} defaultValue={defaults[name] ?? ""}
          onChange={(e) => setIsNew((m) => ({ ...m, [name]: e.target.value === NEW }))}>
          <option value="">—</option>
          <option value={NEW}>{t(`inbox.outcome.new.${name}`)}</option>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>{err(name)}</label>
      {isNew[name] && <div className="space-y-2 rounded-lg border border-dashed border-accent/60 p-2">
        <label className={lbl}><span className="font-medium">{t(`inbox.outcome.f.${newField}`)} *</span>
          <Input id={`outcome-${newField}`} name={newField} required defaultValue={defaults[newField] ?? ""} />{err(newField)}</label>
        {extra}
        <p className="text-xs text-muted">{t(`inbox.outcome.new.hint_${name}`)}</p>
      </div>}
    </div>
  );
  const sel = (name: string, opts: Option[], required = false) => (
    <label className={lbl}><span className="font-medium">{t(`inbox.outcome.f.${name}`)}{required ? " *" : ""}</span>
      <Select id={`outcome-${name}`} name={name} required={required} defaultValue={defaults[name] ?? ""}>
        <option value="">—</option>{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>{err(name)}</label>
  );
  if (state?.ok) {
    return <Alert tone="ok"><span className="font-medium">{t(`inbox.outcome.done.${kind}`)}</span>{" "}
      {state.data?.href && <Link href={String(state.data.href)} className="text-accent underline">{t("inbox.outcome.open")}</Link>}</Alert>;
  }
  return (
    <div className="space-y-3">
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t("inbox.outcome.choose")}</legend>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {OUTCOMES.map((o) => (
            <label key={o} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-sm ${kind === o ? "border-accent bg-accent/10" : "border-border"} ${allowed.includes(o) ? "" : "cursor-not-allowed opacity-50"}`}>
              <input type="radio" name="outcome-kind" value={o} checked={kind === o} disabled={!allowed.includes(o)} onChange={() => setKind(o)} />
              <span>{t(`inbox.outcome.k.${o}`)}{o === proposed && <span className="block text-xs text-muted">{t("inbox.outcome.proposed")}</span>}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <form key={kind} onSubmit={submitKeepingValues(action)} className="space-y-3" aria-label={t(`inbox.outcome.k.${kind}`)}>
        <input type="hidden" name="client_token" value={token} />
        {kind === "prospect" && <>
          {text("title", true)}
          <div className="grid gap-3 sm:grid-cols-2">{sel("legal_entity_id", options.entities, true)}{selNew("client_org_id", options.organizations, "new_client_name")}</div>
          <div className="grid gap-3 sm:grid-cols-3">{text("currency", true)}{text("estimated_amount")}{text("deadline", false, "date")}</div>
        </>}
        {kind === "devis_fournisseur" && <>
          {selNew("opportunity_id", options.opportunities, "new_opportunity_title", true, sel("legal_entity_id", options.entities, true))}
          <div className="grid gap-3 sm:grid-cols-2">{selNew("supplier_org_id", options.suppliers, "new_supplier_name", true)}{text("quote_ref")}</div>
          <div className="grid gap-3 sm:grid-cols-2">{text("currency", true)}{text("quote_date", false, "date")}</div>
        </>}
        {kind === "facture" && <>
          <div className="grid gap-3 sm:grid-cols-2">{sel("project_id", options.projects, true)}{selNew("org_id", options.suppliers, "new_supplier_name", true)}</div>
          <div className="grid gap-3 sm:grid-cols-3">{text("number", true)}{text("issue_date", true, "date")}{text("due_date", false, "date")}</div>
          <div className="grid gap-3 sm:grid-cols-3">{text("currency", true)}{text("amount_ht", true)}{text("tax_amount")}</div>
        </>}
        {kind === "action_projet" && <>
          {sel("project_id", options.projects, true)}{text("title", true)}
          <div className="grid gap-3 sm:grid-cols-2">{text("due_date", false, "date")}
            <label className={lbl}><span className="font-medium">{t("inbox.outcome.f.priority")}</span>
              <Select id="outcome-priority" name="priority" defaultValue="3">{[1, 2, 3, 4].map((p) => <option key={p} value={p}>{t(`enums.priority.${p}`)}</option>)}</Select></label></div>
        </>}
        {kind === "rapport_technique" && <>
          <div className="grid gap-3 sm:grid-cols-2">{sel("project_id", options.projects, true)}{sel("equipment_id", options.equipment)}</div>{text("title", true)}
        </>}
        {kind === "depense" && <>
          <div className="grid gap-3 sm:grid-cols-2">{sel("project_id", options.projects, true)}
            <label className={lbl}><span className="font-medium">{t("inbox.outcome.f.category")} *</span>
              <Select id="outcome-category" name="category" required defaultValue={defaults.category ?? "transport"}>
                {["transport", "hebergement", "repas", "materiel", "autre"].map((c) => <option key={c} value={c}>{t(`enums.expenseCategory.${c}`)}</option>)}</Select></label></div>
          {text("label", true)}
          <div className="grid gap-3 sm:grid-cols-2">{text("spent_on", true, "date")}{text("currency", true)}</div>
          <div className="grid gap-3 sm:grid-cols-2">{text("amount_ttc", true)}{text("tax_amount")}</div>
        </>}
        {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
        <p className="text-xs text-muted">{t(`inbox.outcome.hint.${kind}`)}</p>
        <Button type="submit" variant="accent" disabled={pending}>{t(`inbox.outcome.create.${kind}`)}</Button>
      </form>
    </div>
  );
}
