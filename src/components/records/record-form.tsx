"use client";
import { submitKeepingValues } from "@/lib/form";
import { useActionState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { saveRecordAction } from "@/lib/actions/records";
import { RECORD_DEFS, type FieldSpec, type OptionSource, type RecordKind } from "@/lib/records/defs";
import type { ActionState } from "@/lib/actions/result";
import { cn } from "@/lib/utils";

export type Option = { value: string; label: string };
export type OptionsMap = Partial<Record<OptionSource, Option[]>>;

interface Props {
  kind: RecordKind;
  initial?: Record<string, unknown> | null;
  context?: Record<string, string>;
  options?: OptionsMap;
  onDone?: (state: ActionState) => void;
  onCancel?: () => void;
  submitLabel?: string;
  /** Champs à ne pas afficher (ex. projet déjà connu) */
  omit?: string[];
  /** Valeurs pré-remplies mais modifiables (création) */
  defaults?: Record<string, string>;
}

function str(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.join(", ");
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}

export function RecordForm({ kind, initial, context, options = {}, onDone, onCancel, submitLabel, omit = [], defaults }: Props) {
  const t = useTranslations();
  const def = RECORD_DEFS[kind] as { fields: FieldSpec[] };
  const [state, action, pending] = useActionState(saveRecordAction.bind(null, kind), undefined);
  useEffect(() => { if (state?.ok) onDone?.(state); }, [state, onDone]);
  const fe = state?.fieldErrors ?? {};

  const value = (f: FieldSpec) => context?.[f.name] ?? (initial ? str(initial[f.name]) : defaults?.[f.name] ?? f.defaultValue ?? "");
  const label = (f: FieldSpec) => t(`fields.${f.name}`);

  const control = (f: FieldSpec) => {
    const common = { id: `f-${kind}-${f.name}`, name: f.name, required: f.required, "aria-invalid": !!fe[f.name], "aria-describedby": fe[f.name] ? `f-${kind}-${f.name}-error` : undefined };
    switch (f.type) {
      case "textarea":
        return <Textarea {...common} defaultValue={value(f)} rows={f.name === "body" ? 6 : 3} />;
      case "select": {
        const opts: Option[] = f.source ? options[f.source] ?? [] : (f.options ?? []).map((o) => ({ value: o, label: t(`enums.${f.enumKey}.${o}`) }));
        return (
          <Select {...common} defaultValue={value(f)}>
            {!f.required && <option value="">{t("common.none")}</option>}
            {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        );
      }
      case "multiselect": {
        const selected = new Set(Array.isArray(initial?.[f.name]) ? (initial![f.name] as string[]) : []);
        return (
          <fieldset className="flex flex-wrap gap-2" aria-label={label(f)}>
            {(f.options ?? []).map((o) => (
              <label key={o} className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-sm has-checked:border-accent has-checked:bg-accent/10">
                <input type="checkbox" name={f.name} value={o} defaultChecked={selected.has(o)} className="accent-[var(--accent)]" />
                {t(`enums.${f.enumKey}.${o}`)}
              </label>
            ))}
          </fieldset>
        );
      }
      case "checkbox":
        return (
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" name={f.name} defaultChecked={initial ? initial[f.name] === true : (defaults?.[f.name] ?? f.defaultValue) === "true"} className="h-4 w-4 accent-[var(--accent)]" />
            {t(`fields.${f.name}_hint`)}
          </label>
        );
      default:
        return <Input {...common} type={f.type === "tags" ? "text" : f.type} defaultValue={value(f)} maxLength={f.max} />;
    }
  };

  return (
    // Soumission manuelle : évite la réinitialisation automatique du formulaire par React après l'action
    // (sinon, en cas d'erreur, les saisies seraient perdues et les listes reviendraient silencieusement au premier choix)
    <form className="space-y-4" noValidate={false}
      onSubmit={submitKeepingValues(action)}>
      {initial?.id != null && <input type="hidden" name="id" value={String(initial.id)} />}
      {initial?.version != null && <input type="hidden" name="version" value={String(initial.version)} />}
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {def.fields.filter((f) => !omit.includes(f.name)).map((f) =>
          f.hidden || (context && f.name in context) ? (
            <input key={f.name} type="hidden" name={f.name} value={value(f)} />
          ) : (
            <Field key={f.name} label={label(f) + (f.required ? " *" : "")} htmlFor={`f-${kind}-${f.name}`} error={fe[f.name]}
              hint={f.hint ? t(f.hint) : f.type === "tags" ? t("common.commaSeparated") : undefined} className={cn(f.full && "sm:col-span-2")}>
              {control(f)}
            </Field>
          ),
        )}
      </div>
      <div className="flex justify-end gap-2">
        {onCancel && <Button variant="outline" onClick={onCancel}>{t("common.cancel")}</Button>}
        <Button type="submit" disabled={pending}>{pending ? t("common.loading") : submitLabel ?? t("common.save")}</Button>
      </div>
    </form>
  );
}
