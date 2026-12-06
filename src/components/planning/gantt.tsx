import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/feedback";
import { ganttLabelEvery, ganttPos, ganttTicks, type GanttZoom } from "@/lib/domain/gantt";
import { cn } from "@/lib/utils";

export interface GanttRow {
  key: string;
  level: 0 | 1;
  label: string;
  code?: string;
  href?: string;
  /** Barre (période) */
  start?: string | null;
  end?: string | null;
  /** Losange (jalon) */
  milestone?: string | null;
  tone: "normal" | "late" | "done";
  badge?: { label: string; tone: "ok" | "warn" | "danger" | "info" | "neutral" };
  note?: string;
}

/** Planning en frise (rendu serveur, sans script) : barres de période, jalons, retards, ligne « aujourd'hui ». */
export async function Gantt({ rows, from, to, zoom, today }: { rows: GanttRow[]; from: string; to: string; zoom: GanttZoom; today: string }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const ticks = ganttTicks(from, to, zoom);
  const label = (iso: string) => fmt.dateTime(new Date(`${iso}T00:00:00Z`), zoom === "semaine" ? { day: "numeric", month: "short", timeZone: "UTC" } : { month: "short", year: "2-digit", timeZone: "UTC" });
  // Libellés espacés (un trait sur k) pour qu'ils ne se chevauchent jamais, quelle que soit la durée affichée
  const every = ganttLabelEvery(ticks.length, 10);
  const short = (iso: string) => fmt.dateTime(new Date(`${iso}T00:00:00Z`), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const now = ganttPos(today, from, to);
  const todayLine = now.clipped ? null : <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-info" style={{ left: `${now.pct}%` }} />;

  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface" tabIndex={0} aria-label={t("planning.title")}>
      <div className="grid min-w-[900px] grid-cols-[minmax(220px,340px)_1fr] text-sm">
        <div className="sticky left-0 z-10 border-b border-r border-border bg-surface-2 px-3 py-2 text-xs font-medium text-muted">{t("planning.rowHeader")}</div>
        <div className="relative h-9 border-b border-border bg-surface-2">
          {ticks.map((d, i) => {
            const p = ganttPos(d, from, to).pct;
            return <span key={d} className="absolute top-0 h-full whitespace-nowrap border-l border-border pl-1.5 pt-2 text-xs text-muted" style={{ left: `${p}%` }}>{i % every === 0 && p < 94 ? label(d) : null}</span>;
          })}
          {todayLine}
        </div>
        {rows.map((r) => {
          const bar = r.start && r.end ? { a: ganttPos(r.start, from, to), b: ganttPos(r.end, from, to) } : null;
          const ms = r.milestone ? ganttPos(r.milestone, from, to) : null;
          const barTone = r.tone === "late" ? "border-danger bg-danger/15" : r.tone === "done" ? "border-ok bg-ok/15" : "border-info bg-info/15";
          const msTone = r.tone === "late" ? "bg-danger" : r.tone === "done" ? "bg-ok" : "bg-accent";
          // Libellé dans sa colonne : deux lignes au plus (texte complet au survol), jamais par-dessus la frise
          const title = r.href ? <Link href={r.href} title={r.label} className="line-clamp-2 break-words hover:underline">{r.label}</Link> : <span title={r.label} className="line-clamp-2 break-words">{r.label}</span>;
          return (
            <div key={r.key} className="contents">
              <div className={cn("sticky left-0 z-10 flex min-h-12 min-w-0 items-center gap-2 overflow-hidden border-b border-r border-border bg-surface px-3 py-1.5", r.level === 1 && "pl-8 text-[13px]")}>
                {r.code && <span className="shrink-0 font-mono text-xs text-muted">{r.code}</span>}
                <span className={cn("min-w-0 flex-1", r.level === 0 && "font-medium")}>{title}
                  {r.note && <span className={cn("block text-xs", r.tone === "late" ? "text-danger" : "text-muted")}>{r.note}</span>}</span>
                {r.badge && <span className="shrink-0"><Badge tone={r.badge.tone}>{r.badge.label}</Badge></span>}
              </div>
              <div className="relative min-h-12 overflow-hidden border-b border-border">
                {ticks.map((d) => <span key={d} aria-hidden className="absolute inset-y-0 border-l border-border/60" style={{ left: `${ganttPos(d, from, to).pct}%` }} />)}
                {todayLine}
                {bar && !(bar.a.clipped === "after" || bar.b.clipped === "before") && (
                  <span className={cn("absolute top-1/2 h-4 -translate-y-1/2 rounded-sm border", barTone)}
                    style={{ left: `${bar.a.pct}%`, width: `${Math.max(0.6, bar.b.pct - bar.a.pct)}%` }}
                    title={`${short(r.start!)} → ${short(r.end!)}`} />
                )}
                {ms && !ms.clipped && (
                  <span className={cn("absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45", msTone)} style={{ left: `${ms.pct}%` }} title={short(r.milestone!)} />
                )}
                {ms && ms.clipped && (
                  <span className={cn("absolute top-1/2 -translate-y-1/2 text-xs", r.tone === "late" ? "text-danger" : "text-muted", ms.clipped === "before" ? "left-1" : "right-1")}>
                    {ms.clipped === "before" ? "◀ " : ""}{short(r.milestone!)}{ms.clipped === "after" ? " ▶" : ""}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-4 border-t border-border px-3 py-2 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm border border-info bg-info/15" />{t("planning.legend.period")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rotate-45 bg-accent" />{t("planning.legend.milestone")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rotate-45 bg-danger" />{t("planning.legend.late")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rotate-45 bg-ok" />{t("planning.legend.done")}</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 bg-info" />{t("planning.legend.today")}</span>
      </div>
    </div>
  );
}

/** Lignes du planning à partir des projets et de leurs jalons. */
export function buildGanttRows(
  projects: { id: string; code: string; title: string; start_date: string | null; end_date: string | null; health?: "critique" | "vigilance" | "ok" }[],
  milestones: { id: string; project_id: string; title: string; due_date: string; status: string; achieved_on: string | null; depends_due: string | null }[],
  today: string,
  labels: { late: (days: number) => string; health: (h: "critique" | "vigilance" | "ok") => string; withProjects: boolean },
): GanttRow[] {
  const rows: GanttRow[] = [];
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
  for (const p of projects) {
    const ms = milestones.filter((m) => m.project_id === p.id);
    if (labels.withProjects) {
      const late = ms.some((m) => !["atteint", "annule"].includes(m.status) && m.due_date < today);
      rows.push({
        key: `p-${p.id}`, level: 0, code: p.code, label: p.title, href: `/projects/${p.id}?tab=planning`,
        start: p.start_date, end: p.end_date ?? (p.start_date ? ms.at(-1)?.due_date ?? null : null), tone: late ? "late" : "normal",
        badge: p.health ? { label: labels.health(p.health), tone: p.health === "critique" ? "danger" : p.health === "vigilance" ? "warn" : "ok" } : undefined,
      });
    }
    for (const m of ms) {
      if (m.status === "annule") continue;
      const done = m.status === "atteint";
      const late = !done && m.due_date < today;
      rows.push({
        key: `m-${m.id}`, level: labels.withProjects ? 1 : 0, label: m.title, href: labels.withProjects ? `/projects/${p.id}?tab=planning` : undefined,
        start: m.depends_due && m.depends_due < m.due_date ? m.depends_due : null, end: m.depends_due && m.depends_due < m.due_date ? m.due_date : null,
        milestone: done && m.achieved_on ? m.achieved_on : m.due_date, tone: done ? "done" : late ? "late" : "normal",
        note: late ? labels.late(days(m.due_date, today)) : undefined,
      });
    }
  }
  return rows;
}
