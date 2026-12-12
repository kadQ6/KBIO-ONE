import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { groupByDay } from "@/components/agenda/agenda-card";
import { Legend, Panel } from "@/components/today/dashboard";
import { agendaRange, loadAgenda } from "@/lib/connectors/calendar-service";
import type { Tx } from "@/lib/db/context";
import { addDays } from "@/lib/domain/today";
import { cn } from "@/lib/utils";

export type DayItemKind = "milestone" | "business" | "maintenance" | "agenda";
export type DayItem = { key: string; day: string; kind: DayItemKind; title: string; href: string; code?: string; done?: boolean };
const DOT: Record<DayItemKind, string> = { milestone: "bg-accent", business: "bg-info", maintenance: "bg-primary", agenda: "bg-muted" };
export const DAYS = 14;
const ISO = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Période affichée (14 jours à partir de `cal`, défaut aujourd'hui) et jour sélectionné (`jour`, dans la période). */
export function calendarWindow(today: string, cal?: string, jour?: string) {
  const from = cal && ISO.test(cal) && !Number.isNaN(Date.parse(cal)) ? cal : today;
  const to = addDays(from, DAYS - 1);
  const day = jour && ISO.test(jour) && jour >= from && jour <= to ? jour : null;
  return { from, to, day };
}

/**
 * Éléments datés de la période (RLS) : jalons (atteints compris, hors annulés), échéances commerciales (remise d'offre,
 * prochaine action, réponse fournisseur attendue), maintenances préventives planifiées. CTE matérialisées avant jointure aux projets.
 */
export async function loadDayItems(tx: Tx, from: string, to: string, opts: { business: boolean; bio: boolean; businessLabel: (k: string) => string }): Promise<DayItem[]> {
  const [ms, biz, plans] = await Promise.all([
    tx`WITH m AS MATERIALIZED (SELECT id, title, due_date, status, project_id FROM milestones
         WHERE status <> 'annule' AND due_date BETWEEN ${from}::date AND ${to}::date)
       SELECT m.id, m.title, m.due_date::text AS day, m.status, p.id AS project_id, p.code FROM m JOIN projects p ON p.id = m.project_id
       WHERE p.status <> 'annule' AND p.archived_at IS NULL ORDER BY m.due_date LIMIT 200`,
    opts.business ? tx`SELECT id, kind, title, due::text AS day, opp_id FROM (
        SELECT o.id, 'deadline' AS kind, o.title, o.deadline AS due, o.id AS opp_id FROM opportunities o
          WHERE o.archived_at IS NULL AND o.deadline BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT o.id, 'next_action', coalesce(o.next_action, o.title), o.next_action_date, o.id FROM opportunities o
          WHERE o.archived_at IS NULL AND o.next_action_date BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT r.id, 'rfq', r.title, r.due_date, r.opportunity_id FROM rfqs r
          WHERE r.status = 'envoyee' AND r.due_date BETWEEN ${from}::date AND ${to}::date
      ) x ORDER BY due, title LIMIT 200` : Promise.resolve([]),
    opts.bio ? tx`SELECT mp.id, mp.label, mp.next_due_on::text AS day, e.id AS equipment_id, e.code FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id
      WHERE mp.active AND mp.next_due_on BETWEEN ${from}::date AND ${to}::date AND e.archived_at IS NULL ORDER BY mp.next_due_on LIMIT 200` : Promise.resolve([]),
  ]);
  return [
    ...ms.map((m) => ({ key: `m-${m.id}`, day: String(m.day), kind: "milestone" as const, title: String(m.title), href: `/projects/${m.project_id}?tab=planning`, code: String(m.code), done: m.status === "atteint" })),
    ...biz.map((b) => ({ key: `b-${b.kind}-${b.id}`, day: String(b.day), kind: "business" as const, title: `${opts.businessLabel(String(b.kind))} · ${b.title}`, href: `/business/opportunities/${b.opp_id}` })),
    ...plans.map((m) => ({ key: `p-${m.id}`, day: String(m.day), kind: "maintenance" as const, title: String(m.label), href: `/biomedical/equipment/${m.equipment_id}`, code: String(m.code) })),
  ];
}

/**
 * Frise de 14 jours (2026-12-10, retour utilisateur) : chaque jour est cliquable et affiche tous ses éléments ; navigation
 * période précédente / aujourd'hui / période suivante. Sans jour choisi : les prochains éléments de la période.
 */
export async function NextDays({ items, today, from, day, timeZone, userId, tenantId }: {
  items: DayItem[]; today: string; from: string; day: string | null; timeZone: string; userId: string; tenantId: string;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const agenda = await loadAgenda({ userId, tenantId }).catch(() => ({ state: "none" as const }));
  const all: DayItem[] = [...items];
  if (agenda.state === "ok") {
    for (const [d, evs] of groupByDay(agenda.events, timeZone, from, DAYS)) {
      for (const e of evs) all.push({ key: `ag-${e.uid}-${e.start}`, day: d, kind: "agenda", title: e.title, href: "/today/agenda" });
    }
  }
  const days = Array.from({ length: DAYS }, (_, i) => addDays(from, i));
  const to = days[DAYS - 1]!;
  const byDay = new Map(days.map((d) => [d, all.filter((x) => x.day === d)]));
  const sorted = [...all].sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title));
  const dayDate = (iso: string) => new Date(`${iso}T12:00:00Z`);
  const kinds: DayItemKind[] = ["milestone", "business", "maintenance", ...(agenda.state === "ok" ? ["agenda" as const] : [])];
  const href = (cal: string, jour?: string) => `/today?${cal !== today ? `cal=${cal}&` : ""}${jour ? `jour=${jour}` : ""}#quatorze-jours`.replace("?#", "#").replace("&#", "#");
  const range = agendaRange(today);
  const outOfAgenda = agenda.state === "ok" && (from < range.first || to > range.last);
  const isCurrent = from === today;
  const longDay = (d: string) => fmt.dateTime(dayDate(d), { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const shortRange = `${fmt.dateTime(dayDate(from), { day: "numeric", month: "short", timeZone: "UTC" })} – ${fmt.dateTime(dayDate(to), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`;
  const listed = day ? byDay.get(day) ?? [] : sorted.filter((x) => x.day >= (from < today && to >= today ? today : from)).slice(0, 5);

  return (
    <Panel id="quatorze-jours" title={isCurrent ? t("today.dash.next14") : t("today.dash.period", { range: shortRange })} link={{ href: "/today/agenda", label: t("agenda.open") }}>
      <nav className="mb-2 flex flex-wrap items-center gap-2 text-sm" aria-label={t("today.dash.calNav")}>
        <Link href={href(addDays(from, -DAYS))} className="rounded-md border border-border px-2.5 py-1 hover:bg-surface-2"><span aria-hidden>‹ </span>{t("today.dash.prevPeriod")}</Link>
        {!isCurrent && <Link href={href(today, today)} className="rounded-md border border-border px-2.5 py-1 hover:bg-surface-2">{t("common.today")}</Link>}
        <Link href={href(addDays(from, DAYS))} className="rounded-md border border-border px-2.5 py-1 hover:bg-surface-2">{t("today.dash.nextPeriod")}<span aria-hidden> ›</span></Link>
        {isCurrent ? null : <span className="text-xs text-muted">{shortRange}</span>}
      </nav>
      <ol className="grid grid-cols-7 gap-1 sm:grid-cols-14" aria-label={t("today.dash.days")}>
        {days.map((d) => {
          const list = byDay.get(d) ?? [];
          const weekend = [0, 6].includes(dayDate(d).getUTCDay());
          const selected = d === day;
          const isToday = d === today;
          return (
            <li key={d}>
              <Link href={selected ? href(from) : href(from, d)} aria-current={selected ? "date" : undefined}
                title={list.map((x) => `${t(`today.dash.kind.${x.kind}`)} : ${x.title}`).join("\n") || undefined}
                className={cn("flex min-h-20 flex-col items-center rounded-lg border p-1 text-center hover:border-accent/60",
                  selected ? "border-accent bg-accent/15 ring-2 ring-accent/40" : isToday ? "border-accent bg-accent/5" : "border-border",
                  weekend && !selected && !isToday && "bg-surface-2/60", d < today && !selected && "opacity-70")}>
                <span className="sr-only">{`${longDay(d)}${list.length ? ` — ${t("today.dash.itemsCount", { n: list.length })}` : ""}`}</span>
                <span aria-hidden className="text-[11px] uppercase text-muted">{fmt.dateTime(dayDate(d), { weekday: "short", timeZone: "UTC" })}</span>
                <span aria-hidden className={cn("text-sm font-semibold tabular-nums", isToday || selected ? "text-accent" : "text-fg")}>{fmt.dateTime(dayDate(d), { day: "numeric", timeZone: "UTC" })}</span>
                <span className="mt-1 flex flex-wrap justify-center gap-0.5" aria-hidden>
                  {list.slice(0, 6).map((x) => <span key={x.key} className={cn("h-2 w-2 rounded-full", DOT[x.kind])} />)}
                </span>
                {list.length > 6 && <span aria-hidden className="text-[10px] text-muted">+{list.length - 6}</span>}
              </Link>
            </li>
          );
        })}
      </ol>
      <Legend items={kinds.map((k) => ({ label: t(`today.dash.kind.${k}`), className: DOT[k] }))} />
      {outOfAgenda && <p className="mt-2 text-xs text-muted">{t("today.dash.agendaRange", { first: fmt.dateTime(dayDate(range.first), { dateStyle: "medium", timeZone: "UTC" }), last: fmt.dateTime(dayDate(range.last), { dateStyle: "medium", timeZone: "UTC" }) })}</p>}
      <div id="jour-detail" className="mt-3">
        {day && <h3 className="mb-1 flex items-center justify-between gap-2 text-sm font-semibold">
          <span className="first-letter:uppercase">{day === today ? `${t("common.today")} · ${longDay(day)}` : longDay(day)}</span>
          <Link href={href(from)} className="text-xs font-normal text-muted hover:underline">{t("today.dash.closeDay")}</Link></h3>}
        {listed.length === 0 ? <p className="text-sm text-muted">{day ? t("today.dash.dayEmpty") : isCurrent ? t("today.dash.next14Empty") : t("today.dash.periodEmpty")}</p> : (
          <ul className="divide-y divide-border text-sm">
            {listed.map((x) => (
              <li key={x.key} className="flex items-center gap-2 py-1.5">
                <span className={cn("h-2 w-2 shrink-0 rounded-full", DOT[x.kind])} aria-hidden />
                {!day && <span className="w-24 shrink-0 text-muted">{x.day === today ? t("common.today") : fmt.dateTime(dayDate(x.day), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}</span>}
                <Link href={x.href} className={cn("min-w-0 truncate text-fg hover:underline", x.done && "text-muted line-through")}>{x.code ? <span className="font-mono text-xs text-muted">{x.code} </span> : null}{x.title}</Link>
                <span className="ml-auto shrink-0 text-xs text-muted">{x.done ? `${t(`today.dash.kind.${x.kind}`)} · ${t("today.dash.reached")}` : t(`today.dash.kind.${x.kind}`)}</span>
              </li>
            ))}
          </ul>
        )}
        {!day && sorted.length > listed.length && <p className="mt-1 text-xs text-muted">{t("today.dash.clickDay")}</p>}
      </div>
    </Panel>
  );
}
