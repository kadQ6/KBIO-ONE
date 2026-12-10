import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Legend, MiniBars, Panel, Ring, Segments, StatTile, type FocusKind, type Tone } from "@/components/today/dashboard";
import { loadByMonth, missionConflicts, monthEnd, monthOf, monthsBetween, overlapDays, rateAt, rateTotal, type HrRate } from "@/lib/domain/hr";
import { D } from "@/lib/domain/money";
import { addDays, daysBetween } from "@/lib/domain/today";
import { isoDay } from "@/lib/utils";

type R = Record<string, unknown>;
/** Une fin de contrat à moins de ce nombre de jours est signalée. */
export const CONTRACT_END_DAYS = 45;
/** Une mission « prévue » qui démarre dans moins de ce nombre de jours doit être confirmée. */
export const MISSION_CONFIRM_DAYS = 14;
/** Mois suivis dans la courbe de charge (mois courant inclus). */
export const LOAD_MONTHS = 6;
const PROJECT_CLASS = ["bg-accent", "bg-ok", "bg-warn", "bg-accent/60", "bg-ok/60", "bg-warn/60"];
const FREE_CLASS = "bg-muted/40";

/** Mois `month` + n (YYYY-MM-01). */
function plusMonths(month: string, n: number): string {
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7)) - 1 + n;
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}

/**
 * Fiche équipe — tableau de bord (2026-12-10), calculé sur les données déjà chargées par la fiche (aucun salaire pour les rôles non habilités) :
 * charge du mois (anneau), charge des 6 prochains mois, missions et indisponibilités, coût du mois (admin, direction, finance) ou notes de frais ;
 * « À faire maintenant » = coût manquant, mois non affecté, mission à confirmer ou à clôturer, chevauchement mission / indisponibilité,
 * fin de contrat proche, notes de frais en attente ; complétude de la fiche et répartition de la charge du mois par projet.
 */
export async function PersonDashboard({ p, allocations, rates, expenses, absences, missions, today, costs }: {
  p: R; allocations: R[]; rates: R[]; expenses: R[]; absences: R[]; missions: R[]; today: string; costs: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const monthLabel = (m: string, long = false) => fmt.dateTime(new Date(`${m.slice(0, 7)}-15T12:00:00Z`), long ? { month: "long", year: "numeric", timeZone: "UTC" } : { month: "short", timeZone: "UTC" });
  const pct = (v: number) => `${fmt.number(v, { maximumFractionDigits: 1 })} %`;
  const archived = !!p.archived_at;
  const cur = monthOf(today);
  const loads = loadByMonth(allocations.map((a) => ({ month: String(a.month), percent: String(a.percent) })));
  const loadOf = (m: string) => (loads.get(m) ?? D(0)).toNumber();
  const load = loadOf(cur);
  const curAllocs = allocations.filter((a) => a.month === cur);

  // Charge à 6 mois (mois courant inclus)
  const months = monthsBetween(cur, plusMonths(cur, LOAD_MONTHS - 1));
  const points = months.map((m) => ({ key: m, label: monthLabel(m), value: loadOf(m), title: `${monthLabel(m, true)} : ${pct(loadOf(m))}` }));
  const unallocated = months.filter((m) => loadOf(m) === 0).length;
  const avg = months.length ? months.reduce((a, m) => a + loadOf(m), 0) / months.length : 0;

  // Missions et indisponibilités
  type M = { id: string; start_on: string; end_on: string; status: string; destination: string; purpose: string };
  const ms = missions as unknown as M[];
  const active = ms.filter((m) => m.status !== "annulee" && m.status !== "terminee");
  const ongoing = active.find((m) => m.start_on <= today && m.end_on >= today);
  const upcoming = active.filter((m) => m.start_on > today).sort((a, b) => a.start_on.localeCompare(b.start_on));
  const toClose = active.filter((m) => m.end_on < today);
  const toConfirm = upcoming.filter((m) => m.status === "prevue" && daysBetween(today, m.start_on) <= MISSION_CONFIRM_DAYS);
  const abs = absences as unknown as { start_on: string; end_on: string }[];
  const conflicts = missionConflicts(active, abs);
  const monthSpan = { start_on: cur, end_on: monthEnd(cur) };
  const absentDays = Math.min(daysBetween(monthSpan.start_on, monthSpan.end_on) + 1, abs.reduce((a, x) => a + overlapDays(monthSpan, x), 0));
  const nextAbsence = abs.filter((a) => a.end_on >= today).sort((a, b) => a.start_on.localeCompare(b.start_on))[0];

  // Coût du mois (rôles habilités) : coût mensuel en vigueur × charge
  const rate = costs ? rateAt(rates as unknown as HrRate[], cur) : null;
  const ccy = rate?.currency ?? "EUR";
  const money = (v: number) => fmt.number(v, { style: "currency", currency: ccy });
  const monthCost = rate ? rateTotal(rate).mul(load).div(100).toNumber() : 0;
  const pending = expenses.filter((e) => e.status === "soumise" || e.status === "approuvee");
  const year = expenses.filter((e) => e.status !== "rejetee" && isoDay(e.spent_on) >= addDays(today, -365));

  // Contrat
  const end = p.end_on ? isoDay(p.end_on) : null;
  const endIn = end ? daysBetween(today, end) : null;

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const focus: Focus[] = [];
  if (!archived) {
    if (costs && !rate) focus.push({ key: "cost", kind: "action", title: t("personDash.f.cost"), sub: t("personDash.f.costSub"), href: "#rh-couts", cta: t("personDash.cta.fill") });
    if (end && endIn !== null && endIn < 0) focus.push({ key: "ended", kind: "risk", title: t("personDash.f.ended", { date: d(end) }), sub: t("personDash.f.endedSub"), href: "#rh-entete", cta: t("personDash.cta.open") });
    else if (end && endIn !== null && endIn <= CONTRACT_END_DAYS) focus.push({ key: "end", kind: "po", title: t("personDash.f.end", { date: d(end), days: endIn }), sub: t("personDash.f.endSub"), href: "#rh-entete", cta: t("personDash.cta.open") });
    if (load === 0 && !(endIn !== null && endIn < 0)) focus.push({ key: "alloc", kind: "action", title: t("personDash.f.alloc", { month: monthLabel(cur, true) }), sub: t("personDash.f.allocSub"), href: "#rh-affectations", cta: t("personDash.cta.allocate") });
    for (const m of conflicts.slice(0, 3)) focus.push({ key: `c-${m.id}`, kind: "risk", title: t("personDash.f.conflict", { place: m.destination }), sub: `${d(m.start_on)} → ${d(m.end_on)}`, href: "#rh-missions", cta: t("personDash.cta.plan") });
    for (const m of toConfirm.slice(0, 3)) focus.push({ key: `p-${m.id}`, kind: "action", title: t("personDash.f.confirm", { place: m.destination }), sub: t("personDash.f.confirmSub", { date: d(m.start_on), days: daysBetween(today, m.start_on) }), href: "#rh-missions", cta: t("personDash.cta.confirm") });
    for (const m of toClose.slice(0, 3)) focus.push({ key: `e-${m.id}`, kind: "action", title: t("personDash.f.close", { place: m.destination }), sub: t("personDash.f.closeSub", { date: d(m.end_on) }), href: "#rh-missions", cta: t("personDash.cta.close") });
  }
  if (pending.length) focus.push({ key: "exp", kind: "po", title: t("personDash.f.expenses", { n: pending.length }), sub: t("personDash.f.expensesSub"), href: "#rh-notes", cta: t("personDash.cta.see") });

  const internal = !p.employer_org_id;
  const steps = [
    { key: "employer", ok: !!(p.employer_entity_id || p.employer_org_id) },
    { key: "job", ok: !!p.job_title },
    ...(internal ? [{ key: "account", ok: !!p.user_id }] : []),
    { key: "skills", ok: ((p.skills as string[] | null) ?? []).length > 0 },
    ...(costs ? [{ key: "cost", ok: !!rate }] : []),
    { key: "allocated", ok: load > 0 },
    { key: "planned", ok: months.slice(1, 4).every((m) => loadOf(m) > 0) },
    { key: "noConflict", ok: conflicts.length === 0 },
  ];
  const okSteps = steps.filter((s) => s.ok).length;

  const parts = [
    ...curAllocs.map((a, i) => ({ key: String(a.id), value: Number(a.percent), className: PROJECT_CLASS[i % PROJECT_CLASS.length]!, label: String(a.project_code) })),
    ...(load < 100 ? [{ key: "free", value: 100 - load, className: FREE_CLASS, label: t("personDash.free") }] : []),
  ];
  const loadTone: Tone | null = archived ? null : load === 0 ? "warn" : load >= 100 ? "ok" : null;

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("personDash.load")} value={pct(load)} href="#rh-affectations"
          sub={t("personDash.loadSub", { n: curAllocs.length, free: pct(Math.max(0, 100 - load)) })}
          trend={loadTone ? { text: load === 0 ? t("personDash.unallocated") : t("personDash.full"), tone: loadTone } : null}>
          <Ring value={load} max={100} label={t("personDash.loadRing", { pct: pct(load), month: monthLabel(cur, true) })} />
        </StatTile>
        <StatTile label={t("personDash.forward", { n: LOAD_MONTHS })} value={pct(avg)}
          sub={t("personDash.forwardSub")}
          trend={unallocated > 0 && !archived ? { text: t("personDash.monthsFree", { n: unallocated }), tone: "warn" } : null}>
          <div className="mt-2"><MiniBars points={points} label={t("personDash.forwardChart", { n: LOAD_MONTHS })} /></div>
        </StatTile>
        <StatTile label={t("personDash.missions")} href="#rh-missions"
          value={ongoing ? t("personDash.onMission") : upcoming[0] ? d(upcoming[0].start_on) : "—"}
          sub={[ongoing ? `${ongoing.destination} → ${d(ongoing.end_on)}` : upcoming[0] ? upcoming[0].destination : t("personDash.noMission"),
            t("personDash.upcoming", { n: upcoming.length }),
            absentDays > 0 ? t("personDash.absentDays", { n: absentDays }) : nextAbsence ? t("personDash.nextAbsence", { date: d(nextAbsence.start_on) }) : null].filter(Boolean).join(" · ")}
          trend={conflicts.length ? { text: t("personDash.conflicts", { n: conflicts.length }), tone: "danger" } : null} />
        {costs ? (
          <StatTile label={t("personDash.cost")} value={rate ? money(monthCost) : "—"} href="#rh-couts"
            sub={rate ? t("personDash.costSub", { full: money(rateTotal(rate).toNumber()), pct: pct(load) }) : t("hr.noCost")}
            trend={!rate && !archived ? { text: t("personDash.costMissing"), tone: "danger" } : null} />
        ) : (
          <StatTile label={t("personDash.expenses")} value={fmt.number(pending.length)} href="#rh-notes"
            sub={t("personDash.expensesSub", { n: year.length })} />
        )}
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="rh-a-faire" title={t("personDash.focus")} className="lg:col-span-3">
          {archived && focus.length === 0 ? <p className="text-sm text-muted">{t("personDash.archived")}</p> : focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("personDash.allClear")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
        </Panel>
        <Panel id="rh-fiche" title={t("personDash.cycle", { ok: okSteps, total: steps.length })} className="lg:col-span-2">
          <ul className="mb-4 space-y-1.5 text-sm">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span aria-hidden className={s.ok ? "text-ok" : "text-muted"}>{s.ok ? "✓" : "○"}</span>
                <span>{t(`personDash.step.${s.key}`)}</span>
                <span className="sr-only">{s.ok ? t("invoiceDash.done") : t("invoiceDash.todo")}</span>
              </li>
            ))}
          </ul>
          <h3 className="mb-2 text-xs font-medium text-muted">{t("personDash.split", { month: monthLabel(cur, true) })}</h3>
          <Segments label={t("personDash.splitChart", { month: monthLabel(cur, true) })}
            parts={parts.map((x) => ({ key: x.key, value: x.value, className: x.className, title: `${x.label} : ${pct(x.value)}` }))} />
          <Legend items={parts.map((x) => ({ label: `${x.label} (${pct(x.value)})`, className: x.className }))} />
        </Panel>
      </div>
    </>
  );
}
