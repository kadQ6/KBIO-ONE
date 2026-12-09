import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Legend, Panel, Ring, Segments, StatTile, type FocusKind } from "@/components/today/dashboard";
import { checklistProgress, labourOf } from "@/lib/domain/gmao";

type R = Record<string, unknown>;
const RESULTS = ["conforme", "conforme_reserves", "non_conforme", "aucun"] as const;
/** Résultats par équipement : statuts réservés (conforme / réserves / non conforme), gris si non renseigné. */
const RESULT_CLASS: Record<(typeof RESULTS)[number], string> = { conforme: "bg-ok", conforme_reserves: "bg-warn", non_conforme: "bg-danger", aucun: "bg-muted/40" };

/**
 * Fiche intervention — tableau de bord (2026-12-09) : avancement du dossier jusqu'à la validation (étapes vérifiées sur les données),
 * contrôles des check-lists, réserves (bloquantes), temps et pièces ; « Pour clôturer » = étapes manquantes, chacune avec son geste ;
 * résultats par équipement. Calculé à partir des données déjà chargées par la fiche.
 */
export async function InterventionDashboard({ data, baseRate }: { data: {
  itv: R; equipment: R[]; reservations: R[]; signatures: R[]; reports: R[]; parts: R[]; workers: R[]; checklists: R[]; checkItems: R[]; measurements: R[]; partReservations: R[];
}; baseRate: number | null }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const { itv } = data;
  const status = String(itv.status);
  const done = status === "terminee" || status === "validee";
  const checks = checklistProgress(data.checkItems.map((i) => ({ required: !!i.required, outcome: (i.outcome as string | null) ?? null })));
  const blocking = Number(itv.blocking ?? 0);
  const openRes = data.reservations.filter((r) => r.status !== "levee");
  const lab = labourOf({ duration_hours: itv.duration_hours === null || itv.duration_hours === undefined ? null : Number(itv.duration_hours),
    workers: data.workers.map((w) => ({ hours: Number(w.hours), rate: w.hourly_rate === null ? null : Number(w.hourly_rate) })) }, baseRate);
  const pendingParts = data.partReservations.filter((r) => r.status === "active").length;

  type Step = { key: string; ok: boolean; kind: FocusKind; href: string; cta: string };
  const steps: Step[] = [
    { key: "equipment", ok: data.equipment.length > 0, kind: "action", href: "#equipements", cta: t("interventionDash.cta.add") },
    { key: "result", ok: !!itv.result, kind: "action", href: "#decisions", cta: t("interventionDash.cta.fill") },
    ...(data.checklists.length ? [{ key: "checks", ok: checks.missing === 0, kind: "action" as const, href: "#controles", cta: t("interventionDash.cta.complete") }] : []),
    { key: "reservations", ok: blocking === 0, kind: "reservation", href: "#reserves", cta: t("interventionDash.cta.lift") },
    { key: "signature", ok: data.signatures.length > 0, kind: "action", href: "#signatures", cta: t("interventionDash.cta.sign") },
    { key: "finished", ok: done, kind: "intervention", href: "#decisions", cta: t("interventionDash.cta.finish") },
    { key: "report", ok: data.reports.length > 0, kind: "action", href: "#pv", cta: t("interventionDash.cta.generate") },
    { key: "validated", ok: status === "validee", kind: "intervention", href: "#decisions", cta: t("interventionDash.cta.validate") },
  ];
  const okSteps = steps.filter((s) => s.ok).length;
  const missing = steps.filter((s) => !s.ok);
  const byResult = RESULTS.map((r) => ({ key: r, n: data.equipment.filter((e) => (r === "aucun" ? !e.result : e.result === r)).length }));

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("interventionDash.progress")} value={`${okSteps}/${steps.length}`}
          sub={status === "annulee" ? t("enums.interventionStatus.annulee") : missing[0] ? t("interventionDash.nextStep", { step: t(`interventionDash.step.${missing[0].key}`) }) : t("interventionDash.complete")}>
          <Ring value={okSteps} max={steps.length} label={t("interventionDash.progressRing", { ok: okSteps, total: steps.length })} />
        </StatTile>
        <StatTile label={t("interventionDash.checks")} value={checks.total ? `${checks.done}/${checks.total}` : "—"} href="#controles"
          sub={checks.total ? t("interventionDash.checksSub", { missing: checks.missing, measures: data.measurements.length }) : t("interventionDash.noChecklist", { measures: data.measurements.length })}
          trend={checks.nok > 0 ? { text: t("interventionDash.nok", { n: checks.nok }), tone: "danger" } : null} />
        <StatTile label={t("interventionDash.reservations")} value={String(openRes.length)} href="#reserves"
          sub={t("interventionDash.reservationsSub", { total: data.reservations.length })}
          trend={blocking > 0 ? { text: t("interventionDash.blocking", { n: blocking }), tone: "danger" } : null} />
        <StatTile label={t("interventionDash.time")} value={`${fmt.number(lab.hours, { maximumFractionDigits: 1 })} h`}
          sub={t("interventionDash.timeSub", { workers: data.workers.length, parts: data.parts.length })}
          trend={pendingParts > 0 ? { text: t("interventionDash.partsPending", { n: pendingParts }), tone: "warn" } : null} />
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="intervention-cloture" title={t("interventionDash.focus")} className="lg:col-span-3">
          {status === "annulee" ? <p className="text-sm text-muted">{t("bio.itv.cancelled")}</p> : missing.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("interventionDash.complete")}</p></div>
          ) : (
            <ol className="space-y-2">
              {missing.slice(0, 5).map((s) => <FocusItem key={s.key} kind={s.kind} title={t(`interventionDash.step.${s.key}`)} sub={t(`interventionDash.why.${s.key}`)} href={s.href} cta={s.cta} />)}
            </ol>
          )}
        </Panel>
        <Panel id="intervention-resultats" title={t("interventionDash.byResult")} className="lg:col-span-2">
          {data.equipment.length === 0 ? <p className="text-sm text-muted">{t("interventionDash.noEquipment")}</p> : <>
            <Segments label={t("interventionDash.byResultChart")} parts={byResult.map((r) => ({ key: r.key, value: r.n, className: RESULT_CLASS[r.key],
              title: `${r.key === "aucun" ? t("interventionDash.notSet") : t(`enums.interventionResult.${r.key}`)} : ${r.n}` }))} />
            <Legend items={byResult.map((r) => ({ label: `${r.key === "aucun" ? t("interventionDash.notSet") : t(`enums.interventionResult.${r.key}`)} (${r.n})`, className: RESULT_CLASS[r.key] }))} />
          </>}
        </Panel>
      </div>
    </>
  );
}
