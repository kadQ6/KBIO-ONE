import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { groupByDay } from "@/components/agenda/agenda-card";
import { Legend, Panel } from "@/components/today/dashboard";
import { loadAgenda } from "@/lib/connectors/calendar-service";
import { addDays } from "@/lib/domain/today";
import { cn } from "@/lib/utils";

export type DayItemKind = "milestone" | "business" | "maintenance" | "agenda";
export type DayItem = { key: string; day: string; kind: DayItemKind; title: string; href: string; code?: string };
const DOT: Record<DayItemKind, string> = { milestone: "bg-accent", business: "bg-info", maintenance: "bg-primary", agenda: "bg-muted" };

/** « Les 14 prochains jours » : frise d'un coup d'œil (jalons, échéances commerciales, maintenances, agenda) puis les prochains éléments. */
export async function NextDays({ items, today, timeZone, userId, tenantId }: { items: DayItem[]; today: string; timeZone: string; userId: string; tenantId: string }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const agenda = await loadAgenda({ userId, tenantId }).catch(() => ({ state: "none" as const }));
  const all: DayItem[] = [...items];
  if (agenda.state === "ok") {
    for (const [day, evs] of groupByDay(agenda.events, timeZone, today, 14)) {
      for (const e of evs) all.push({ key: `ag-${e.uid}-${e.start}`, day, kind: "agenda", title: e.title, href: "/today/agenda" });
    }
  }
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i));
  const byDay = new Map(days.map((d) => [d, all.filter((x) => x.day === d)]));
  const upcoming = [...all].sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title)).slice(0, 5);
  const dayDate = (iso: string) => new Date(`${iso}T12:00:00Z`);
  const kinds: DayItemKind[] = ["milestone", "business", "maintenance", ...(agenda.state === "ok" ? ["agenda" as const] : [])];

  return (
    <Panel id="quatorze-jours" title={t("today.dash.next14")} link={{ href: "/today/agenda", label: t("agenda.open") }}>
      <ol className="grid grid-cols-7 gap-1 sm:grid-cols-14" aria-label={t("today.dash.next14")}>
        {days.map((d, i) => {
          const list = byDay.get(d) ?? [];
          const weekend = [0, 6].includes(dayDate(d).getUTCDay());
          return (
            <li key={d} title={list.map((x) => `${t(`today.dash.kind.${x.kind}`)} : ${x.title}`).join("\n") || undefined}
              className={cn("flex min-h-20 flex-col items-center rounded-lg border p-1 text-center", i === 0 ? "border-accent bg-accent/5" : "border-border", weekend && i !== 0 && "bg-surface-2/60")}>
              <span className="text-[11px] uppercase text-muted">{fmt.dateTime(dayDate(d), { weekday: "short", timeZone: "UTC" })}</span>
              <span className={cn("text-sm font-semibold tabular-nums", i === 0 ? "text-accent" : "text-fg")}>{fmt.dateTime(dayDate(d), { day: "numeric", timeZone: "UTC" })}</span>
              <span className="mt-1 flex flex-wrap justify-center gap-0.5" aria-hidden>
                {list.slice(0, 6).map((x) => <span key={x.key} className={cn("h-2 w-2 rounded-full", DOT[x.kind])} />)}
              </span>
              {list.length > 0 && <span className="sr-only">{t("today.dash.itemsCount", { n: list.length })}</span>}
              {list.length > 6 && <span className="text-[10px] text-muted">+{list.length - 6}</span>}
            </li>
          );
        })}
      </ol>
      <Legend items={kinds.map((k) => ({ label: t(`today.dash.kind.${k}`), className: DOT[k] }))} />
      {upcoming.length === 0 ? <p className="mt-3 text-sm text-muted">{t("today.dash.next14Empty")}</p> : (
        <ul className="mt-3 divide-y divide-border text-sm">
          {upcoming.map((x) => (
            <li key={x.key} className="flex items-center gap-2 py-1.5">
              <span className={cn("h-2 w-2 shrink-0 rounded-full", DOT[x.kind])} aria-hidden />
              <span className="w-24 shrink-0 text-muted">{x.day === today ? t("common.today") : fmt.dateTime(dayDate(x.day), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}</span>
              <Link href={x.href} className="min-w-0 truncate text-fg hover:underline">{x.code ? <span className="font-mono text-xs text-muted">{x.code} </span> : null}{x.title}</Link>
              <span className="ml-auto shrink-0 text-xs text-muted">{t(`today.dash.kind.${x.kind}`)}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
