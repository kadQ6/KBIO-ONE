"use client";
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { ActionError, useRun } from "@/components/actions/use-run";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Input, Textarea } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import { createPhaseMilestonesAction, saveNatureDataAction, saveTemplateConfigAction } from "@/lib/actions/project-nature";
import { DOC_KINDS, INDICATORS, type DocKind, type Indicator, type NatureField } from "@/lib/domain/project-natures";
import { submitKeepingValues } from "@/lib/form";

const lbl = "block space-y-1 text-sm";

/** Formulaire adapté à la nature : champs du modèle + champs ajoutés par la personnalisation. */
export function NatureDataForm({ projectId, fields, extraFields, values }: {
  projectId: string; fields: NatureField[]; extraFields: { key: string; label: string }[]; values: Record<string, string | number>;
}) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(saveNatureDataAction.bind(null, projectId), undefined);
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-3" aria-label={t("projects.nature.dataTitle")}>
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      {state?.ok && <Alert tone="ok">{t("common.saved")}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <label key={f.key} className={lbl}><span className="font-medium">{t(`projects.nature.fields.${f.key}`)}</span>
            <Input id={`nature-${f.key}`} name={f.key} type={f.type === "date" ? "date" : "text"} inputMode={f.type === "number" ? "decimal" : undefined}
              defaultValue={values[f.key] === undefined ? "" : String(values[f.key])} /></label>
        ))}
        {extraFields.map((f) => (
          <label key={f.key} className={lbl}><span className="font-medium">{f.label}</span>
            <Input id={`nature-${f.key}`} name={f.key} defaultValue={values[f.key] === undefined ? "" : String(values[f.key])} /></label>
        ))}
      </div>
      <Button type="submit" size="sm" disabled={pending}>{t("common.save")}</Button>
    </form>
  );
}

/** Personnalisation du modèle de ce projet (gestionnaires) : phases, indicateurs, documents, champs. */
export function TemplateConfigPanel({ projectId, phases, indicators, documents, extraFields, customized }: {
  projectId: string; phases: string[]; indicators: Indicator[]; documents: DocKind[]; extraFields: string[]; customized: boolean;
}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(saveTemplateConfigAction.bind(null, projectId), undefined);
  const reset = useRun();
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>{t("projects.nature.customize")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("projects.nature.customize")}>
        <form onSubmit={submitKeepingValues(action)} className="space-y-4">
          {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
          {state?.ok && <Alert tone="ok">{t("common.saved")}</Alert>}
          <label className={lbl}><span className="font-medium">{t("projects.nature.phasesInput")}</span>
            <Textarea id="tpl-phases" name="phases" rows={6} defaultValue={phases.join("\n")} />
            <span className="text-xs text-muted">{t("projects.nature.phasesHint")}</span></label>
          <fieldset>
            <legend className="mb-1 text-sm font-medium">{t("projects.nature.indicators")}</legend>
            <div className="grid gap-1 sm:grid-cols-2">
              {INDICATORS.map((k) => <label key={k} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="indicators" value={k} defaultChecked={indicators.includes(k)} />{t(`projects.nature.ind.${k}`)}</label>)}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-1 text-sm font-medium">{t("projects.nature.documents")}</legend>
            <div className="grid gap-1">
              {DOC_KINDS.map((k) => <label key={k} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="documents" value={k} defaultChecked={documents.includes(k)} />{t(`projects.nature.docs.${k}`)}</label>)}
            </div>
          </fieldset>
          <label className={lbl}><span className="font-medium">{t("projects.nature.extraFields")}</span>
            <Textarea id="tpl-extra" name="extraFields" rows={3} defaultValue={extraFields.join("\n")} />
            <span className="text-xs text-muted">{t("projects.nature.extraHint")}</span></label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending}>{t("common.save")}</Button>
            {customized && <Button variant="ghost" disabled={reset.pending} onClick={() => reset.run(() => {
              const f = new FormData(); f.set("reset", "1");
              return saveTemplateConfigAction(projectId, undefined, f);
            }, () => setOpen(false))}>{t("projects.nature.reset")}</Button>}
          </div>
          <ActionError state={reset.state} block />
        </form>
      </SidePanel>
    </>
  );
}

export function CreatePhaseMilestones({ projectId, missing }: { projectId: string; missing: number }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => createPhaseMilestonesAction(projectId))}>
        {t("projects.nature.createMilestones", { n: missing })}</Button>
      <ActionError state={state} />
    </span>
  );
}
