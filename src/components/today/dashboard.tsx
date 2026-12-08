import Link from "next/link";
import { AlertTriangle, ArrowRight, CalendarDays, CheckCircle2, CircleCheck, Gavel, Wrench } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Tableau de bord « Aujourd'hui » (2026-12-08) : briques visuelles sans logique métier.
 * Les données sont calculées par la page ; chaque graphique a un libellé accessible et une infobulle (title) par marque.
 */

export type Tone = "danger" | "warn" | "ok" | "accent" | "neutral";
const TONE_TEXT: Record<Tone, string> = { danger: "text-danger", warn: "text-warn", ok: "text-ok", accent: "text-accent", neutral: "text-muted" };
const TONE_SOFT: Record<Tone, string> = {
  danger: "bg-danger/10 text-danger", warn: "bg-warn/10 text-warn", ok: "bg-ok/10 text-ok", accent: "bg-accent/10 text-accent", neutral: "bg-surface-2 text-muted",
};

export function Panel({ title, link, id, children, className }: { title: string; link?: { href: string; label: string }; id?: string; children: React.ReactNode; className?: string }) {
  return (
    <section id={id} aria-labelledby={id ? `${id}-title` : undefined} className={cn("min-w-0 scroll-mt-20 rounded-2xl border border-border bg-surface p-4 sm:p-5", className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={id ? `${id}-title` : undefined} className="text-base font-semibold text-fg">{title}</h2>
        {link && <Link href={link.href} className="text-sm font-medium text-accent hover:underline">{link.label}</Link>}
      </div>
      {children}
    </section>
  );
}

/** Tuile chiffrée : libellé, grand nombre, ligne de contexte (tendance) et un visuel compact. */
export function StatTile({ label, value, sub, trend, href, children }: {
  label: string; value: string; sub?: React.ReactNode; trend?: { text: string; tone: Tone } | null; href?: string; children?: React.ReactNode;
}) {
  const body = (
    <>
      <p className="pr-14 text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 text-3xl font-bold tabular-nums text-fg">{value}</p>
      <p className="mt-0.5 text-sm text-muted">
        {sub}{trend ? <> {sub ? "· " : ""}<span className={cn("font-semibold", TONE_TEXT[trend.tone])}>{trend.text}</span></> : null}
      </p>
      {children ? <div className="mt-3">{children}</div> : null}
    </>
  );
  const cls = "relative block min-w-0 rounded-2xl border border-border bg-surface p-4 sm:p-5";
  return href ? <Link href={href} className={cn(cls, "transition-colors hover:border-accent/50")}>{body}</Link> : <div className={cls}>{body}</div>;
}

/** Anneau de progression (une seule valeur). */
export function Ring({ value, max, label }: { value: number; max: number; label: string }) {
  const r = 22, c = 2 * Math.PI * r, pct = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <svg className="absolute right-4 top-4 h-14 w-14" viewBox="0 0 54 54" role="img" aria-label={label}>
      <title>{label}</title>
      <circle cx="27" cy="27" r={r} fill="none" className="stroke-surface-2" strokeWidth="7" />
      {pct > 0 && <circle cx="27" cy="27" r={r} fill="none" className="stroke-accent" strokeWidth="7" strokeLinecap="round"
        strokeDasharray={`${c * pct} ${c}`} transform="rotate(-90 27 27)" />}
    </svg>
  );
}

/** Mini-histogramme (une série) : le dernier mois est mis en avant ; une infobulle par barre. */
export function MiniBars({ points, label }: { points: { key: string; label: string; value: number; title: string }[]; label: string }) {
  const max = Math.max(...points.map((p) => p.value), 0);
  return (
    <div role="img" aria-label={label} className="flex h-10 items-end gap-1">
      {points.map((p, i) => (
        <div key={p.key} title={p.title} className="flex h-full flex-1 flex-col justify-end">
          <div className={cn("rounded-t", i === points.length - 1 ? "bg-accent" : "bg-accent/35")}
            style={{ height: max > 0 && p.value > 0 ? `${Math.max(8, (p.value / max) * 100)}%` : "3px" }} />
        </div>
      ))}
    </div>
  );
}

/** Barre segmentée (parts d'un tout), 2 px d'espace entre segments ; libellés en dessous. */
export function Segments({ parts, label }: { parts: { key: string; value: number; className: string; title: string }[]; label: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  return (
    <div role="img" aria-label={label} className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-surface-2">
      {total > 0 && parts.filter((p) => p.value > 0).map((p) => <div key={p.key} title={p.title} className={p.className} style={{ flexGrow: p.value, flexBasis: 0 }} />)}
    </div>
  );
}

export type FocusKind = "reservation" | "authorization" | "action" | "milestone" | "risk" | "po" | "gonogo" | "intervention" | "receivable" | "vat" | "business" | "maintenance";
const FOCUS_ICON: Record<FocusKind, { icon: React.ComponentType<{ className?: string }>; tone: Tone }> = {
  reservation: { icon: AlertTriangle, tone: "danger" }, authorization: { icon: AlertTriangle, tone: "danger" }, risk: { icon: AlertTriangle, tone: "danger" },
  milestone: { icon: CalendarDays, tone: "danger" }, action: { icon: CircleCheck, tone: "accent" }, po: { icon: CheckCircle2, tone: "warn" },
  gonogo: { icon: Gavel, tone: "warn" }, intervention: { icon: CheckCircle2, tone: "warn" }, receivable: { icon: ArrowRight, tone: "danger" },
  vat: { icon: ArrowRight, tone: "warn" }, business: { icon: CalendarDays, tone: "warn" }, maintenance: { icon: Wrench, tone: "warn" },
};

/** Une priorité : icône, titre, contexte, et un seul geste (lien ou contrôle fourni). */
export function FocusItem({ kind, title, sub, href, cta, control }: { kind: FocusKind; title: string; sub?: string; href: string; cta: string; control?: React.ReactNode }) {
  const { icon: Icon, tone } = FOCUS_ICON[kind];
  return (
    <li className="flex items-center gap-3 rounded-xl border border-border p-3">
      <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", TONE_SOFT[tone])} aria-hidden><Icon className="h-5 w-5" /></span>
      <div className="min-w-0 flex-1">
        <Link href={href} className="block truncate font-semibold text-fg hover:underline">{title}</Link>
        {sub ? <p className="truncate text-sm text-muted">{sub}</p> : null}
      </div>
      {control ?? <Link href={href} className="shrink-0 rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-accent-fg hover:opacity-90">{cta}</Link>}
    </li>
  );
}

export function Chip({ href, label, count, tone }: { href: string; label: string; count: number; tone: Tone }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-sm font-medium text-fg hover:border-accent/50">
      {label}<span className={cn("min-w-5 rounded-full px-1.5 text-center text-xs font-bold", TONE_SOFT[tone])}>{count}</span>
    </Link>
  );
}

/** Portefeuille : une case par projet, couleur = santé, motif court ; infobulle = titre et prochain jalon. */
export function HealthTile({ href, code, reason, title, health }: { href: string; code: string; reason?: string; title: string; health: "critique" | "vigilance" | "ok" }) {
  const tone = health === "critique" ? TONE_SOFT.danger : health === "vigilance" ? TONE_SOFT.warn : TONE_SOFT.ok;
  return (
    <li><Link href={href} title={title} className={cn("block min-h-14 rounded-lg p-2 text-xs font-semibold leading-tight hover:ring-2 hover:ring-accent/40", tone)}>
      <span className="block truncate">{code}</span>
      {reason ? <span className="mt-0.5 block truncate font-normal opacity-90">{reason}</span> : null}
    </Link></li>
  );
}

export function Legend({ items }: { items: { label: string; className: string }[] }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {items.map((i) => <li key={i.label} className="inline-flex items-center gap-1.5"><span className={cn("h-2.5 w-2.5 rounded-sm", i.className)} aria-hidden />{i.label}</li>)}
    </ul>
  );
}
