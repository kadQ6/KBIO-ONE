import { getTranslations } from "next-intl/server";
import { Badge, Card } from "@/components/ui/feedback";
import { CreatePhaseMilestones, NatureDataForm, TemplateConfigPanel } from "@/components/projects/nature-client";
import { indicatorAllowed, parseTemplateConfig, type PhaseState } from "@/lib/domain/project-natures";
import type { ProjectNatureData } from "@/lib/queries/project-nature";
import { cn } from "@/lib/utils";

const STATE_TONE: Record<PhaseState, "ok" | "danger" | "accent" | "neutral" | "warn"> = {
  fait: "ok", en_retard: "danger", en_cours: "accent", a_venir: "neutral", sans_jalon: "warn",
};

/**
 * Synthèse adaptée à la nature du projet : parcours des phases (jalons), indicateurs calculés,
 * données propres à la nature, documents générés ; personnalisation du modèle par les gestionnaires.
 */
export async function NaturePanel({ projectId, nature, rawConfig, canManage, canWrite, access }: {
  projectId: string; nature: ProjectNatureData; rawConfig: unknown; canManage: boolean; canWrite: boolean;
  access: { bio: boolean; purchases: boolean; finance: boolean };
}) {
  const t = await getTranslations();
  const { template: tpl, progress, indicators, data } = nature;
  const cfg = parseTemplateConfig(rawConfig);
  const missing = progress.phases.filter((p) => p.state === "sans_jalon").length;
  const shown = tpl.indicators.filter((k) => indicatorAllowed(k, access));
  const fieldsCount = tpl.fields.length + tpl.extraFields.length;

  return (
    <div className="mb-4 space-y-4">
      <Card id="parcours">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">{t("projects.nature.journey")}</h2>
            <p className="text-xs text-muted">{t(`projects.nature.natures.${tpl.nature}`)}{tpl.customized ? ` · ${t("projects.nature.customized")}` : ""}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canWrite && missing > 0 && <CreatePhaseMilestones projectId={projectId} missing={missing} />}
            {canManage && <TemplateConfigPanel projectId={projectId} phases={tpl.phases} indicators={tpl.indicators} documents={tpl.documents}
              extraFields={cfg.extraFields ?? []} customized={tpl.customized} />}
          </div>
        </div>
        {tpl.phases.length === 0 ? <p className="text-sm text-muted">{t("projects.nature.noPhases")}</p> : (
          <ol className="grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]" aria-label={t("projects.nature.phases")}>
            {progress.phases.map((p, i) => (
              <li key={p.label} data-state={p.state} className={cn("rounded-lg border p-2 text-sm", i === progress.current ? "border-accent" : "border-border")}>
                <span className="block text-xs text-muted">{i + 1}.</span>
                <span className="block font-medium">{p.label}</span>
                <Badge tone={STATE_TONE[p.state]}>{t(`projects.nature.state.${p.state}`)}</Badge>
                {p.milestone && <span className="mt-1 block text-xs text-muted">{p.milestone.due}</span>}
              </li>
            ))}
          </ol>
        )}
      </Card>

      {shown.length > 0 && (
        <Card id="indicateurs-nature">
          <h2 className="mb-2 text-sm font-semibold">{t("projects.nature.indicators")}</h2>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {shown.map((k) => {
              const v = indicators[k];
              return <div key={k} data-indicator={k} className="rounded-lg border border-border p-2">
                <dt className="text-xs text-muted">{t(`projects.nature.ind.${k}`)}</dt>
                <dd className="text-lg font-semibold tabular-nums">{v.total !== undefined ? `${v.value} / ${v.total}` : v.value}</dd>
              </div>;
            })}
          </dl>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        {fieldsCount > 0 && (
          <Card id="donnees-nature" className="lg:col-span-2">
            <h2 className="mb-2 text-sm font-semibold">{t("projects.nature.dataTitle")}</h2>
            {canManage ? <NatureDataForm projectId={projectId} fields={tpl.fields} extraFields={tpl.extraFields} values={data} /> : (
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                {[...tpl.fields.map((f) => [t(`projects.nature.fields.${f.key}`), data[f.key]] as const), ...tpl.extraFields.map((f) => [f.label, data[f.key]] as const)]
                  .map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd>{v === undefined || v === "" ? "—" : String(v)}</dd></div>)}
              </dl>
            )}
          </Card>
        )}
        <Card id="documents-modele">
          <h2 className="mb-2 text-sm font-semibold">{t("projects.nature.documents")}</h2>
          {tpl.documents.length === 0 ? <p className="text-sm text-muted">{t("projects.nature.noDocuments")}</p> : (
            <ul className="space-y-1 text-sm">
              {tpl.documents.map((k) => <li key={k}>
                <a href={`/projects/${projectId}/document/${k}`} target="_blank" rel="noopener" className="text-accent hover:underline">{t(`projects.nature.docs.${k}`)} (PDF)</a>
              </li>)}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted">{t("projects.nature.docsHint")}</p>
        </Card>
      </div>
    </div>
  );
}
