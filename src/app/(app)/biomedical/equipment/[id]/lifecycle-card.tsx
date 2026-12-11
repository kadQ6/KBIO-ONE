import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { LifecycleForm } from "@/components/biomedical/lifecycle-form";
import { Badge, Card } from "@/components/ui/feedback";
import type { Tx } from "@/lib/db";
import { LIFECYCLE_STAGES, nextStages, stageIndex, type LifecycleStage } from "@/lib/domain/lifecycle";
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

export async function LifecycleCard({ id, stage, hasSite, data, canEdit, today }: {
  id: string; stage: LifecycleStage | null; hasSite: boolean; data: Awaited<ReturnType<typeof loadLifecycle>>; canEdit: boolean; today: string;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const cur = stageIndex(stage);
  const next = nextStages(stage);
  return (
    <Card id="cycle-de-vie" className="mt-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("bio.lifecycle.title")}</h2>
        <span className="text-sm">{stage ? <Badge tone={stage === "autorise" ? "ok" : stage === "en_maintenance" ? "warn" : "accent"}>{t(`enums.lifecycleStage.${stage}`)}</Badge>
          : <span className="text-muted">{t("bio.lifecycle.untracked")}</span>}</span>
      </div>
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
          {canEdit && next.length > 0 ? <LifecycleForm key={stage ?? "none"} equipmentId={id} next={next} today={today} evidence={data.evidence} habilitated={data.habilitated} hasSite={hasSite} />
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
