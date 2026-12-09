import { getFormatter, getTranslations } from "next-intl/server";
import { Chip, FocusItem, MiniBars, Panel, StatTile, type FocusKind } from "@/components/today/dashboard";
import { planState } from "@/lib/domain/biomedical";
import { lastMonths } from "@/lib/domain/today";
import { isoDay } from "@/lib/utils";

type R = Record<string, unknown>;

/**
 * Fiche équipement — tableau de bord (2026-12-09) : état (réserves bloquantes, garantie), prochaine maintenance préventive,
 * interventions sur 12 mois (histogramme, correctives), heures d'arrêt et passages en atelier ; « À faire maintenant »
 * (réserves bloquantes, préventif en retard, interventions à valider, atelier en cours, accessoires périmés ou défectueux)
 * et répartition par type. Calculé à partir des données déjà chargées par la fiche (RLS).
 */
export async function EquipmentDashboard({ eq, history, plans, reservations, accessories, workshop, today, canValidate }: {
  eq: R; history: R[]; plans: R[]; reservations: R[]; accessories: R[]; workshop: R[]; today: string; canValidate: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: unknown) => fmt.dateTime(new Date(`${isoDay(v)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const months = lastMonths(today, 12);
  const yearStart = `${months[0]}-01`;
  const monthName = (ym: string, style: "long" | "short") => fmt.dateTime(new Date(`${ym}-15T12:00:00Z`), { month: style, year: style === "long" ? "numeric" : undefined, timeZone: "UTC" });

  const blocking = reservations.filter((r) => r.is_blocking && r.status !== "levee");
  const active = plans.filter((p) => p.active && p.next_due_on);
  const nextPlan = [...active].sort((a, b) => isoDay(a.next_due_on).localeCompare(isoDay(b.next_due_on)))[0];
  const nextState = nextPlan ? planState(isoDay(nextPlan.next_due_on), today) : null;
  const overduePlans = active.filter((p) => planState(isoDay(p.next_due_on), today) === "overdue");
  const itv = history.filter((h) => h.status !== "annulee");
  const year = itv.filter((h) => isoDay(h.started_on) >= yearStart);
  const corrective = year.filter((h) => (h.types as string[]).includes("corrective")).length;
  const perMonth = (m: string) => itv.filter((h) => isoDay(h.started_on).slice(0, 7) === m).length;
  const downtime = year.reduce((s, h) => s + Number(h.downtime_hours ?? 0), 0);
  const workshopYear = workshop.filter((w) => isoDay(w.received_on) >= yearStart).length;
  const openWorkshop = workshop.filter((w) => w.status !== "sorti");
  const toValidate = itv.filter((h) => h.status === "terminee");
  const badAccessories = accessories.filter((a) => a.status === "manquant" || a.status === "defectueux" || (a.expires_on && a.status !== "retire" && isoDay(a.expires_on) < today));
  const warrantyOk = eq.warranty_end ? isoDay(eq.warranty_end) >= today : null;
  const byType = Object.entries(year.reduce<Record<string, number>>((acc, h) => { for (const ty of h.types as string[]) acc[ty] = (acc[ty] ?? 0) + 1; return acc; }, {}))
    .sort((a, b) => b[1] - a[1]);
  const typeMax = Math.max(...byType.map(([, n]) => n), 0);

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const candidates: Focus[] = [
    ...blocking.map((r) => ({ key: `r-${r.id}`, kind: "reservation" as const, title: String(r.title), href: `/projects/${r.project_id}?tab=risques`, cta: t("equipmentDash.cta.lift"), sub: t("equipmentDash.blockingSub") })),
    ...overduePlans.map((p) => ({ key: `p-${p.id}`, kind: "maintenance" as const, title: String(p.label), href: "/biomedical?view=maintenance", cta: t("equipmentDash.cta.plan"),
      sub: t("equipmentDash.overdueSince", { date: d(p.next_due_on) }) })),
    ...(canValidate ? toValidate.map((h) => ({ key: `v-${h.id}`, kind: "intervention" as const, title: String(h.title), href: `/biomedical/interventions/${h.id}`, cta: t("equipmentDash.cta.validate"),
      sub: `${h.code} · ${d(h.started_on)}` })) : []),
    ...openWorkshop.map((w) => ({ key: `w-${w.id}`, kind: "maintenance" as const, title: String(w.code), href: `/biomedical/bases/${w.project_id}?tab=atelier`, cta: t("equipmentDash.cta.follow"),
      sub: `${t(`enums.workshopStatus.${w.status}`)} · ${t("equipmentDash.since", { date: d(w.received_on) })}` })),
    ...badAccessories.map((a) => ({ key: `a-${a.id}`, kind: "action" as const, title: String(a.designation), href: "#accessoires", cta: t("equipmentDash.cta.replace"),
      sub: a.expires_on && isoDay(a.expires_on) < today ? t("equipmentDash.expired", { date: d(a.expires_on) }) : t(`enums.accessoryStatus.${a.status}`) })),
  ];
  const focus = candidates.slice(0, 5);

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("equipmentDash.state")} value={t(`enums.equipmentStatus.${eq.status}`)}
          sub={warrantyOk === null ? t("equipmentDash.noWarranty") : warrantyOk ? t("equipmentDash.warrantyUntil", { date: d(eq.warranty_end) }) : t("bio.equipment.warrantyExpired")}
          trend={blocking.length > 0 ? { text: t("equipmentDash.blocking", { n: blocking.length }), tone: "danger" } : null} />
        <StatTile label={t("equipmentDash.nextPreventive")} value={nextPlan ? d(nextPlan.next_due_on) : "—"}
          sub={nextPlan ? `${String(nextPlan.label)} · ${t("equipmentDash.plans", { n: active.length })}` : t("bio.maintenance.empty")}
          trend={nextState === "overdue" ? { text: t("bio.maintenance.overdue"), tone: "danger" } : nextState === "soon" ? { text: t("bio.maintenance.soon"), tone: "warn" } : null} />
        <StatTile label={t("equipmentDash.interventions")} value={String(year.length)} sub={t("equipmentDash.corrective", { n: corrective })}>
          <MiniBars label={t("equipmentDash.interventionsChart")} points={months.map((m) => ({ key: m, label: monthName(m, "short"), value: perMonth(m), title: `${monthName(m, "long")} : ${perMonth(m)}` }))} />
        </StatTile>
        <StatTile label={t("equipmentDash.downtime")} value={`${fmt.number(downtime, { maximumFractionDigits: 1 })} h`} sub={t("equipmentDash.workshop", { n: workshopYear })}
          trend={openWorkshop.length > 0 ? { text: t("equipmentDash.inWorkshop"), tone: "warn" } : null} />
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel id="equipement-focus" title={t("equipmentDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("equipmentDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
          {candidates.length > focus.length && <div className="mt-3 flex flex-wrap gap-2">
            <Chip href="#historique" label={t("equipmentDash.more")} count={candidates.length - focus.length} tone="neutral" /></div>}
        </Panel>
        <Panel id="equipement-types" title={t("equipmentDash.byType")} className="lg:col-span-2">
          {byType.length === 0 ? <p className="text-sm text-muted">{t("equipmentDash.noIntervention")}</p> : (
            <ul className="space-y-2" aria-label={t("equipmentDash.byTypeChart")}>
              {byType.map(([k, n]) => (
                <li key={k} className="text-sm" title={`${t(`enums.interventionType.${k}`)} : ${n}`}>
                  <div className="flex justify-between gap-2"><span className="min-w-0 truncate text-fg">{t(`enums.interventionType.${k}`)}</span><span className="tabular-nums text-fg">{n}</span></div>
                  <span className="mt-1 block h-2.5 rounded-r bg-surface-2"><span className="block h-2.5 rounded-r bg-accent" style={{ width: `${typeMax > 0 ? Math.max(3, (n / typeMax) * 100) : 0}%` }} /></span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
