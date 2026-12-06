/** Échelle de temps du planning (calcul pur, testé). Dates en AAAA-MM-JJ, jours entiers UTC. */
export const GANTT_ZOOMS = ["semaine", "mois", "trimestre"] as const;
export type GanttZoom = (typeof GANTT_ZOOMS)[number];

const DAY = 86_400_000;
const toMs = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Fenêtre affichée autour d'aujourd'hui : [début, fin] selon le zoom. */
export function ganttWindow(today: string, zoom: GanttZoom): { from: string; to: string } {
  const t = toMs(today);
  const [before, after] = zoom === "semaine" ? [14, 70] : zoom === "mois" ? [45, 320] : [120, 640];
  return { from: toIso(t - before * DAY), to: toIso(t + after * DAY) };
}

/** Position en % (0–100) d'une date dans la fenêtre ; hors fenêtre : bornée et signalée. */
export function ganttPos(date: string, from: string, to: string): { pct: number; clipped: "before" | "after" | null } {
  const a = toMs(from), b = toMs(to), x = toMs(date);
  if (x < a) return { pct: 0, clipped: "before" };
  if (x > b) return { pct: 100, clipped: "after" };
  return { pct: ((x - a) / (b - a)) * 100, clipped: null };
}

/** Graduations : lundis (semaine), 1ers du mois (mois), 1ers de trimestre (trimestre). */
export function ganttTicks(from: string, to: string, zoom: GanttZoom): string[] {
  const out: string[] = [];
  const a = toMs(from), b = toMs(to);
  if (zoom === "semaine") {
    const d = new Date(a);
    const shift = (8 - (d.getUTCDay() || 7)) % 7; // prochain lundi (ou le jour même)
    for (let x = a + shift * DAY; x <= b; x += 7 * DAY) out.push(toIso(x));
    return out;
  }
  const step = zoom === "mois" ? 1 : 3;
  const d = new Date(a);
  let y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (zoom === "trimestre") m = Math.floor(m / 3) * 3;
  for (;;) {
    const x = Date.UTC(y, m, 1);
    if (x > b) break;
    if (x >= a) out.push(toIso(x));
    m += step; if (m > 11) { y += Math.floor(m / 12); m %= 12; }
  }
  return out;
}

/** Une graduation sur k reçoit un libellé, pour ne jamais dépasser `max` libellés (les traits restent tous affichés). */
export function ganttLabelEvery(count: number, max = 10): number {
  return Math.max(1, Math.ceil(count / Math.max(1, max)));
}

/** Zoom adapté à la durée affichée : semaines (≤ 4 mois), mois (≤ 13 mois), trimestres au-delà. */
export function ganttZoomFor(from: string, to: string): GanttZoom {
  const days = (toMs(to) - toMs(from)) / DAY;
  return days > 400 ? "trimestre" : days > 120 ? "mois" : "semaine";
}
