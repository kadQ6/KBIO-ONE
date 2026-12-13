import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { LifecycleForm } from "@/components/biomedical/lifecycle-form";
import { Badge, Card } from "@/components/ui/feedback";
import type { Tx } from "@/lib/db";
import { equipmentAxes, LIFECYCLE_STAGES, nextStages, stageIndex, type LifecycleStage } from "@/lib/domain/lifecycle";
import { cn } from "@/lib/utils";

/** Journal du cycle de vie, habilitation de l'utilisateur et interventions validées utilisables comme preuve. */
export async function loadLifecycle(tx: Tx, id: string) {
  const [events, evidence, [h]] = await Promise.all([
    tx`SELECT ev.stage, ev.from_stage, ev.occurred_on::text AS day, ev.note, ev.created_at, u.full_name AS author, i.id AS itv_id, i.code AS itv_code
       FROM equipment_lifecycle_events ev LEFT JOIN users u ON u.id = ev.decided_by LEFT JOIN interventions i ON i.id = ev.evidence_intervention_id
       WHERE ev.equipment_id = ${id} ORDER BY ev.created_at DESC LIMIT 200`,
    tx`SELECT i.id, i.code, i.title, i.types FROM interventions i JOIN intervention_equipment ie ON ie.intervention_id = i.id
       WHERE ie.equipment_id = ${id} AND i.status = 'validee' AND coalesce(i.result, '') <> 'non_conforme' ORDER BY i.started_on DESC LIMIT 100`,
    tx`SELECT app.lifecycle_habilitated(e.tenant_id, e.id) AS ok FROM equipment e WHERE e.id = ${id}`,
  ]);
  const ev = (type: string) => evidence.filter((i) => (i.types as string[]).includes(type)).map((i) => ({ value: String(i.id), label: `${i.code} — ${i.title}` }));
  return { events, habilitated: !!h?.ok, evidence: { installation: ev("installation"), mes: ev("mes"), formation: ev("formation") } };
}

export async function LifecycleCard({ id, stage, status, blocked, held = false, hasSite, data, canEdit, today }: {
  id: string; stage: LifecycleStage | null; status: string; blocked: boolean; held?: boolean; hasSite: boolean; data: Awaited<ReturnType<typeof loadLifecycle>>; canEdit: boolean; today: string;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const cur = stageIndex(stage);
  const next = nextStages(stage, held);
  const ax = equipmentAxes(stage, status, blocked, held);
  return (
    <Card id="cycle-de-vie" className="mt-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("bio.lifecycle.title")}</h2>
        <span className="text-sm">{stage ? <Badge tone={stage === "autorise" ? "ok" : stage === "en_maintenance" ? "warn" : "accent"}>{t(`enums.lifecycleStage.${stage}`)}</Badge>
          : <span className="text-muted">{t("bio.lifecycle.untracked")}</span>}</span>
      </div>
      {/* Trois axes distincts (0045) : déploiement, état technique (GMAO), autorisation clinique */}
      <dl id="axes" className="mb-3 grid gap-2 text-sm sm:grid-cols-4" data-usable={ax.usable}>
        <div><dt className="text-xs text-muted">{t("bio.axes.deployment")}</dt>
          <dd data-axis="deployment">{t(ax.deployment === "termine" || ax.deployment === "non_suivi" ? `bio.axes.dep.${ax.deployment}` : `enums.lifecycleStage.${ax.deployment}`)}</dd></div>
        <div><dt className="text-xs text-muted">{t("bio.axes.technical")}</dt><dd data-axis="technical">{t(`enums.equipmentStatus.${status}`)}</dd></div>
        <div><dt className="text-xs text-muted">{t("bio.axes.clinical")}</dt>
          <dd data-axis="clinical"><Badge tone={ax.clinical === "autorise" ? "ok" : ax.clinical === "suspendu" ? "warn" : "neutral"}>{t(`bio.axes.cl.${ax.clinical}`)}</Badge></dd></div>
        <div><dt className="text-xs text-muted">{t("bio.axes.usable")}</dt>
          <dd><Badge tone={ax.usable === "oui" ? "ok" : ax.usable === "non_verifie" ? "warn" : "danger"}>{t(ax.usable === "oui" ? "bio.axes.yes" : ax.usable === "non_verifie" ? "bio.axes.notVerified" : "bio.axes.no")}</Badge></dd></div>
      </dl>
      {ax.issues.map((k) => <p key={k} data-axis-issue={k} className="mb-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn">{t(`bio.axes.issue.${k}`)}</p>)}
      <ol className="mb-4 grid grid-cols-3 gap-1.5 sm:grid-cols-9" aria-label={t("bio.lifecycle.title")}>
        {LIFECYCLE_STAGES.map((s, i) => {
          const done = stage === "en_maintenance" ? i < 8 : i + 1 < cur;
          const current = i + 1 === cur;
          return <li key={s} data-stage={s} data-state={current ? "current" : done ? "done" : "todo"}
            className={cn("rounded-md border px-2 py-1.5 text-xs", current ? "border-accent bg-accent/10 font-medium" : done ? "border-ok/40 text-ok" : "border-border text-muted")}>
            <span className="block">{i + 1}.</span>{t(`enums.lifecycleStage.${s}`)}</li>;
        })}
      </ol>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          {canEdit && next.length > 0 ? <LifecycleForm key={`${stage ?? "none"}-${held}`} reauth={held && stage === "autorise"} equipmentId={id} next={next} today={today} evidence={data.evidence} habilitated={data.habilitated} hasSite={hasSite} />
            : !canEdit ? <p className="text-sm text-muted">{t("bio.lifecycle.readOnly")}</p> : null}
        </div>
        <div>
          <h3 className="mb-1 text-xs font-medium text-muted">{t("bio.lifecycle.history")}</h3>
          {data.events.length === 0 ? <p className="text-sm text-muted">{t("bio.lifecycle.noHistory")}</p> : (
            <ol className="space-y-1.5 text-sm" id="cycle-historique">
              {data.events.map((e, i) => (
                <li key={i}>
                  <span className="font-medium">{t(`enums.lifecycleStage.${e.stage}`)}</span>
                  <span className="text-xs text-muted"> · {fmt.dateTime(new Date(`${e.day}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })} · {String(e.author ?? "")}</span>
                  {e.itv_id ? <> · <Link href={`/biomedical/interventions/${e.itv_id}`} className="text-xs text-accent hover:underline">{String(e.itv_code)}</Link></> : null}
                  {e.note ? <p className="text-xs text-muted">{String(e.note)}</p> : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Card>
  );
}
