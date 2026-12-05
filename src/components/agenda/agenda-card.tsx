import Link from "next/link";
import { getFormatter, getTimeZone, getTranslations } from "next-intl/server";
import { CalendarDays, MapPin } from "lucide-react";
import { Badge, Card } from "@/components/ui/feedback";
import { loadAgenda } from "@/lib/connectors/calendar-service";
import type { AgendaEvent } from "@/lib/domain/calendar";
import { RefreshCalendarButton } from "./agenda-client";

/** Clé de jour AAAA-MM-JJ dans le fuseau de l'utilisateur. */
const dayKey = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

export function groupByDay(events: AgendaEvent[], timeZone: string, fromDay: string, days: number) {
  const end = new Date(`${fromDay}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + days);
  const endKey = end.toISOString().slice(0, 10);
  const map = new Map<string, AgendaEvent[]>();
  for (const e of events) {
    const k = e.allDay ? e.start : dayKey(new Date(e.start), timeZone);
    // Journée entière commencée avant aujourd'hui et toujours en cours : affichée aujourd'hui
    const key = e.allDay && k < fromDay && e.end > fromDay ? fromDay : k;
    if (key < fromDay || key >= endKey) continue;
    map.set(key, [...(map.get(key) ?? []), e]);
  }
  return [...map].sort(([a], [b]) => a.localeCompare(b));
}

/** Coupe la liste après `limit` évènements au total ; indique le nombre masqué par jour. */
function limitGroups(groups: [string, AgendaEvent[]][], limit: number) {
  const out: [string, AgendaEvent[], number][] = [];
  let left = limit;
  for (const [k, list] of groups) {
    const shown = list.slice(0, Math.max(0, left));
    left -= shown.length;
    if (shown.length > 0) out.push([k, shown, list.length - shown.length]);
  }
  return out;
}

/** Liste d'évènements groupés par jour (utilisée par Aujourd'hui et la page Agenda). */
export async function AgendaDays({ events, days, limit }: { events: AgendaEvent[]; days: number; limit?: number }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const timeZone = await getTimeZone();
  const today = dayKey(new Date(), timeZone);
  const groups = limitGroups(groupByDay(events, timeZone, today, days), limit ?? Infinity);
  if (groups.length === 0) return <p className="text-sm text-muted">{t("agenda.empty", { days })}</p>;
  const tomorrow = (() => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();
  const dayLabel = (k: string) => k === today ? t("agenda.today") : k === tomorrow ? t("agenda.tomorrow")
    : fmt.dateTime(new Date(`${k}T12:00:00Z`), { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const time = (iso: string) => fmt.dateTime(new Date(iso), { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="space-y-3">
      {groups.map(([k, list, more]) => (
        <div key={k}>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{dayLabel(k)}</p>
          <ul className="space-y-1.5 text-sm">
            {list.map((e) => (
              <li key={e.uid} className="flex gap-3">
                <span className="w-24 shrink-0 tabular-nums text-muted">{e.allDay ? t("agenda.allDay") : `${time(e.start)} – ${time(e.end)}`}</span>
                <span className="min-w-0">
                  <span className="block text-fg">{e.title}</span>
                  {e.location && <span className="flex items-center gap-1 truncate text-xs text-muted"><MapPin className="h-3 w-3 shrink-0" aria-hidden />{e.location}</span>}
                </span>
              </li>
            ))}
            {more > 0 && <li className="pl-[108px] text-xs text-muted">{t("agenda.more", { n: more })}</li>}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Carte « Agenda » d'Aujourd'hui : 7 jours, état de connexion explicite. */
export async function AgendaCard({ userId, tenantId }: { userId: string; tenantId: string }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const a = await loadAgenda({ userId, tenantId });
  return (
    <Card id="agenda" className="scroll-mt-20">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-fg"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />{t("agenda.title")}</h2>
        {a.state !== "none" && <span className="flex items-center"><RefreshCalendarButton compact />
          <Link href="/today/agenda" className="text-xs text-accent hover:underline">{t("agenda.open")}</Link></span>}
      </div>
      {a.state === "none" && (
        <div className="space-y-2 text-sm">
          <p className="text-muted">{t("agenda.notConnected")}</p>
          <Link href="/today/agenda" className="inline-flex h-8 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:opacity-90">{t("agenda.connect")}</Link>
        </div>
      )}
      {a.state === "error" && (
        <div className="space-y-1 text-sm">
          <Badge tone="danger">{t(`agenda.err.${a.kind}`)}</Badge>
          <p className="text-xs text-muted">{a.lastSuccessAt ? t("agenda.lastSuccess", { date: fmt.dateTime(a.lastSuccessAt, { dateStyle: "medium", timeStyle: "short" }) }) : null}{" "}
            <Link href="/today/agenda" className="text-accent hover:underline">{t("agenda.fix")}</Link></p>
        </div>
      )}
      {a.state === "ok" && (
        <>
          <AgendaDays events={a.events} days={7} limit={8} />
          <p className="mt-3 text-xs text-muted">{a.label} · {t("agenda.readAt", { date: fmt.dateTime(a.fetchedAt, { timeStyle: "short" }) })}</p>
        </>
      )}
    </Card>
  );
}
