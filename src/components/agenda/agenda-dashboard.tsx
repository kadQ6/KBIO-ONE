import { getFormatter, getTimeZone, getTranslations } from "next-intl/server";
import { MiniBars, StatTile } from "@/components/today/dashboard";
import type { AgendaState } from "@/lib/connectors/calendar-service";
import { addDays } from "@/lib/domain/today";
import { groupByDay } from "./agenda-card";

/**
 * Agenda — tuiles (2026-12-08) : rendez-vous du jour et prochain, 7 prochains jours (histogramme par jour), temps réservé
 * (évènements horaires, journées entières comptées à part) et état de la connexion. Lecture seule ; « — » si non connecté.
 */
export async function AgendaTiles({ agenda, connStatus, lastSuccessAt }: { agenda: AgendaState; connStatus: string | null; lastSuccessAt: string | null }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const timeZone = await getTimeZone();
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const ok = agenda.state === "ok";
  const events = ok ? agenda.events : [];
  const groups = new Map(groupByDay(events, timeZone, today, 7));
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const todayEvents = groups.get(today) ?? [];
  const next = events.filter((e) => !e.allDay && new Date(e.start) > now).sort((a, b) => a.start.localeCompare(b.start))[0];
  const week = days.flatMap((d) => groups.get(d) ?? []);
  const timed = week.filter((e) => !e.allDay);
  const hours = timed.reduce((s, e) => s + Math.max(0, (Date.parse(e.end) - Date.parse(e.start)) / 3_600_000), 0);
  const allDay = week.length - timed.length;
  const dayLabel = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { weekday: "short", day: "numeric", timeZone: "UTC" });
  const time = (iso: string) => fmt.dateTime(new Date(iso), { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const dt = (v: string | Date) => fmt.dateTime(new Date(v), { dateStyle: "medium", timeStyle: "short" });

  const conn = !connStatus || connStatus === "deconnecte" ? "none" : agenda.state === "error" || connStatus === "erreur" ? "error" : "ok";
  return (
    <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatTile label={t("agendaDash.today")} value={ok ? String(todayEvents.length) : "—"}
        sub={!ok ? t("agendaDash.notConnected") : next ? t("agendaDash.next", { when: time(next.start), title: next.title }) : t("agendaDash.noNext")} />
      <StatTile label={t("agendaDash.week")} value={ok ? String(week.length) : "—"} sub={t("agendaDash.weekSub")}>
        {ok && <MiniBars label={t("agendaDash.weekChart")} points={days.map((d) => ({ key: d, label: dayLabel(d), value: (groups.get(d) ?? []).length, title: `${dayLabel(d)} : ${(groups.get(d) ?? []).length}` }))} />}
      </StatTile>
      <StatTile label={t("agendaDash.booked")} value={ok ? `${fmt.number(hours, { maximumFractionDigits: 1 })} h` : "—"}
        sub={ok ? t("agendaDash.bookedSub", { n: allDay }) : t("agendaDash.notConnected")} />
      <StatTile label={t("agendaDash.connection")} value={t(`agendaDash.conn.${conn}`)}
        sub={ok ? t("agendaDash.readAt", { date: dt(agenda.fetchedAt) }) : lastSuccessAt ? t("agendaDash.lastOk", { date: dt(lastSuccessAt) }) : t("agendaDash.connectHint")}
        trend={conn === "error" ? { text: t("agendaDash.fix"), tone: "danger" } : null} />
    </div>
  );
}
