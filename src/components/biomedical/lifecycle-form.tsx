"use client";
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/field";
import { recordLifecycleStepAction } from "@/lib/actions/lifecycle";
import { stageRequirement, type LifecycleStage } from "@/lib/domain/lifecycle";
import { submitKeepingValues } from "@/lib/form";

const lbl = "block space-y-1 text-sm";

/** Étape suivante du cycle de vie : date, commentaire, preuve (intervention validée) selon l'étape. */
export function LifecycleForm({ equipmentId, next, today, evidence, habilitated, hasSite, reauth = false }: {
  /** Suspension clinique (0057) : la réautorisation exige un commentaire motivé */
  reauth?: boolean;
  equipmentId: string; next: LifecycleStage[]; today: string; habilitated: boolean; hasSite: boolean;
  evidence: Record<"installation" | "mes" | "formation", { value: string; label: string }[]>;
}) {
  const t = useTranslations();
  const [stage, setStage] = useState<LifecycleStage>(next[0]!);
  const [state, action, pending] = useActionState(recordLifecycleStepAction.bind(null, equipmentId), undefined);
  const req = stageRequirement(stage);
  const noteRequired = req === "note" || (reauth && stage === "autorise");
  const opts = req === "installation" || req === "mes" || req === "formation" ? evidence[req] : null;
  const blocked = (req === "habilitation" && !habilitated) || (req === "site" && !hasSite) || (opts !== null && opts.length === 0);
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-3" aria-label={t("bio.lifecycle.next")}>
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={lbl}><span className="font-medium">{t("bio.lifecycle.next")}</span>
          <Select id="lifecycle-stage" name="stage" value={stage} onChange={(e) => setStage(e.target.value as LifecycleStage)}>
            {next.map((s) => <option key={s} value={s}>{t(`enums.lifecycleStage.${s}`)}</option>)}
          </Select></label>
        <label className={lbl}><span className="font-medium">{t("bio.lifecycle.date")}</span>
          <Input id="lifecycle-date" name="occurred_on" type="date" required max={today} defaultValue={today} /></label>
      </div>
      {opts !== null && (
        <label className={lbl}><span className="font-medium">{t(`bio.lifecycle.evidence.${req}`)} *</span>
          <Select id="lifecycle-evidence" name="evidence_intervention_id" required>
            <option value="">—</option>{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select></label>
      )}
      <label className={lbl}><span className="font-medium">{t("bio.lifecycle.note")}{noteRequired ? " *" : ""}</span>
        <Textarea id="lifecycle-note" name="note" rows={2} maxLength={2000} required={noteRequired} /></label>
      {reauth && stage === "autorise" && <p className="text-xs text-muted">{t("bio.lifecycle.reauthHelp")}</p>}
      {req === "habilitation" && <p className="text-xs text-muted">{t(habilitated ? "bio.lifecycle.humanDecision" : "bio.lifecycle.notHabilitated")}</p>}
      {req === "site" && !hasSite && <p className="text-xs text-muted">{t("bio.lifecycle.needSite")}</p>}
      {opts !== null && opts.length === 0 && <p className="text-xs text-muted">{t(`bio.lifecycle.noEvidence.${req}`)}</p>}
      <Button type="submit" size="sm" disabled={pending || blocked}>{t(req === "habilitation" ? "bio.lifecycle.authorize" : "bio.lifecycle.record")}</Button>
    </form>
  );
}
