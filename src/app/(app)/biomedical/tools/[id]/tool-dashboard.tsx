import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, MiniBars, Panel, Ring, StatTile, type FocusKind, type Tone } from "@/components/today/dashboard";
import type { ToolValidity } from "@/lib/domain/gmao";
import { daysBetween, lastMonths } from "@/lib/domain/today";
import { isoDay } from "@/lib/utils";

type R = Record<string, unknown>;
const USE_MONTHS = 12;

/**
 * Fiche instrument — tableau de bord (2026-12-10) : validité d'étalonnage (anneau = part de la période restante),
 * historique des étalonnages, utilisation sur 12 mois ; « À faire maintenant » = étalonner (expiré / jamais étalonné),
 * planifier (bientôt), vérifier les interventions après un étalonnage non conforme ou réalisées avec un étalonnage échu.
 */
export async function ToolDashboard({ tool, calibrations, uses, validity, today, edit }: {
  tool: R; calibrations: R[]; uses: R[]; validity: ToolValidity; today: string; edit: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (iso: string) => fmt.dateTime(new Date(`${iso.slice(0, 10)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const ecme = tool.kind === "ecme";
  const due = tool.due ? isoDay(tool.due) : null;
  const left = due ? daysBetween(today, due) : null;
  const period = Number(tool.calibration_months ?? 12) * 30.4;
  const okCal = calibrations.filter((c) => c.result === "conforme").length;
  const lastNok = calibrations[0]?.result === "non_conforme" ? calibrations[0] : null;
  const withExpired = uses.filter((u) => u.calibration_due_on && isoDay(u.started_on) > isoDay(u.calibration_due_on));

  // Utilisation : interventions par mois (12 mois glissants)
  const months = lastMonths(today, USE_MONTHS);
  const perMonth = months.map((m) => uses.filter((u) => isoDay(u.started_on).slice(0, 7) === m).length);
  const monthLabel = (m: string) => fmt.dateTime(new Date(`${m}-15T12:00:00Z`), { month: "short", year: "numeric", timeZone: "UTC" });
  const usesYear = perMonth.reduce((a, b) => a + b, 0);

  const items: { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string }[] = [];
  if (ecme && validity === "expire") items.push({ key: "exp", kind: "risk", href: "#etalonnages", cta: t(edit ? "toolDash.cta.record" : "toolDash.cta.see"),
    title: t("toolDash.f.expired", { days: -(left ?? 0) }), sub: t("toolDash.f.expiredSub") });
  if (ecme && validity === "non_etalonne") items.push({ key: "none", kind: "risk", href: "#etalonnages", cta: t(edit ? "toolDash.cta.record" : "toolDash.cta.see"),
    title: t("toolDash.f.never"), sub: t("toolDash.f.expiredSub") });
  if (ecme && validity === "bientot" && due) items.push({ key: "soon", kind: "po", href: "#etalonnages", cta: t("toolDash.cta.plan"),
    title: t("toolDash.f.soon", { date: d(due), days: left ?? 0 }), sub: t("toolDash.f.soonSub") });
  if (lastNok && uses.length > 0) items.push({ key: "nok", kind: "risk", href: "#utilisations", cta: t("toolDash.cta.check"),
    title: t("gmao.ref.nokImpact", { n: uses.length }), sub: t("toolDash.f.nokSub", { date: d(isoDay(lastNok.calibrated_on)) }) });
  if (withExpired.length > 0) items.push({ key: "late-use", kind: "risk", href: "#utilisations", cta: t("toolDash.cta.check"),
    title: t("toolDash.f.usedExpired", { n: withExpired.length }), sub: t("toolDash.f.usedExpiredSub") });
  if (tool.status === "hors_service") items.push({ key: "hs", kind: "action", href: "#", cta: t("toolDash.cta.see"), title: t("toolDash.f.outOfService"), sub: t("toolDash.f.outOfServiceSub") });

  const tone: Tone | null = validity === "expire" || validity === "non_etalonne" ? "danger" : validity === "bientot" ? "warn" : null;
  return (
    <div className="mb-6">
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <StatTile label={t("toolDash.validity")} href="#etalonnages"
          value={!ecme ? t("enums.toolValidity.sans_objet") : due ? (left! >= 0 ? t("toolDash.daysLeft", { n: left! }) : t("toolDash.daysOver", { n: -left! })) : "—"}
          sub={due ? t("toolDash.validitySub", { date: d(due), months: Number(tool.calibration_months ?? 12) }) : t(`enums.toolValidity.${validity}`)}
          trend={tone ? { text: t(`enums.toolValidity.${validity}`), tone } : null}>
          {ecme && due && <Ring value={Math.max(0, left!)} max={period} label={t("toolDash.validityRing", { n: Math.max(0, left!) })} />}
        </StatTile>
        <StatTile label={t("toolDash.calibrations")} value={fmt.number(calibrations.length)} href="#etalonnages"
          sub={calibrations[0] ? t("toolDash.calibrationsSub", { ok: okCal, date: d(isoDay(calibrations[0].calibrated_on)) }) : t("gmao.ref.noCalibration")}
          trend={lastNok ? { text: t("toolDash.lastNok"), tone: "danger" } : null} />
        <StatTile label={t("toolDash.uses", { n: USE_MONTHS })} value={fmt.number(usesYear)} href="#utilisations"
          sub={uses[0] ? t("toolDash.lastUse", { date: d(isoDay(uses[0].started_on)), total: uses.length }) : t("toolDash.neverUsed")}>
          <div className="mt-2"><MiniBars label={t("toolDash.usesChart", { n: USE_MONTHS })}
            points={months.map((m, i) => ({ key: m, label: monthLabel(m), value: perMonth[i]!, title: `${monthLabel(m)} : ${perMonth[i]}` }))} /></div>
        </StatTile>
      </div>
      <Panel id="outil-a-faire" title={t("toolDash.focus")}>
        {items.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
            <p className="font-medium">{t("toolDash.allClear")}</p></div>
        ) : <ol className="space-y-2">{items.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>}
      </Panel>
    </div>
  );
}
