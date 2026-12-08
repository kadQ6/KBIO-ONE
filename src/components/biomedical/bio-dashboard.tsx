import { cn } from "@/lib/utils";

/**
 * Briques du tableau de bord Biomédical (2026-12-08). Les briques communes sont dans `components/today/dashboard.tsx`.
 */

/** Histogramme vertical libellé (une série, une teinte) : une barre par période, valeur au-dessus, libellé dessous. */
export function LabeledBars({ points, label, highlightFirst }: { points: { key: string; label: string; value: number; title: string }[]; label: string; highlightFirst?: boolean }) {
  const max = Math.max(...points.map((p) => p.value), 0);
  return (
    <ol aria-label={label} className="flex h-40 items-end gap-1.5">
      {points.map((p, i) => (
        <li key={p.key} title={p.title} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
          <span className="text-xs font-semibold tabular-nums text-fg">{p.value > 0 ? p.value : ""}</span>
          <span className={cn("w-full rounded-t", highlightFirst && i === 0 ? "bg-accent" : "bg-accent/45")}
            style={{ height: max > 0 && p.value > 0 ? `${Math.max(6, (p.value / max) * 75)}%` : "3px" }} aria-hidden />
          <span className="w-full truncate text-center text-[11px] text-muted">{p.label}</span>
          <span className="sr-only">{p.title}</span>
        </li>
      ))}
    </ol>
  );
}

/** Barres horizontales libellées (une série) : libellé, barre, valeur. */
export function HBars({ rows, label }: { rows: { key: string; label: string; value: number; title: string }[]; label: string }) {
  const max = Math.max(...rows.map((r) => r.value), 0);
  return (
    <ul aria-label={label} className="space-y-2">
      {rows.map((r) => (
        <li key={r.key} title={r.title} className="grid grid-cols-[7.5rem_1fr_2.5rem] items-center gap-2 text-sm">
          <span className="truncate text-muted">{r.label}</span>
          <span className="h-3 rounded-r bg-surface-2">
            {r.value > 0 && <span className="block h-3 rounded-r bg-accent" style={{ width: `${Math.max(3, (r.value / max) * 100)}%` }} />}
          </span>
          <span className="text-right tabular-nums text-fg">{r.value > 0 ? r.value : "—"}</span>
        </li>
      ))}
    </ul>
  );
}
