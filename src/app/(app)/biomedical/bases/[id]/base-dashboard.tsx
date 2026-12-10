import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Panel, Ring, StatTile, type FocusKind } from "@/components/today/dashboard";
import type { GmaoKpis } from "@/lib/domain/gmao";
import { daysBetween } from "@/lib/domain/today";
import type { loadBaseFocus } from "@/lib/queries/gmao";
import type { Decimal } from "@/lib/domain/money";

type R = Record<string, unknown>;
type Focus = Awaited<ReturnType<typeof loadBaseFocus>>;

/**
 * Base GMAO — tableau de bord (2026-12-10) : disponibilité du parc (anneau, cible), demandes ouvertes et en retard,
 * préventif réalisé, budget consommé ; « À faire maintenant » = équipements en panne, demandes urgentes ou hautes,
 * préventifs échus, ECME à étalonner, pièces sous le seuil. Les indicateurs détaillés restent en dessous.
 */
export async function BaseDashboard({ id, k, budget, focus, target, today, year, money }: {
  id: string; k: GmaoKpis; budget: { planned: Decimal; actual: Decimal }; focus: Focus; target: number; today: string; year: number; money: (v: unknown) => string;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const pct = (v: number | null) => (v === null ? "—" : fmt.number(v, { style: "percent", maximumFractionDigits: 1 }));
  const d = (iso: string) => fmt.dateTime(new Date(`${iso.slice(0, 10)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const base = `/biomedical/bases/${id}`;
  const used = budget.planned.gt(0) ? budget.actual.div(budget.planned).toNumber() : null;

  type F = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const items: F[] = [];
  for (const e of focus.down as R[]) items.push({ key: `e-${e.id}`, kind: "risk", href: `/biomedical/equipment/${e.id}`, cta: t("baseDash.cta.open"),
    title: t("baseDash.f.down", { code: String(e.code), name: String(e.designation) }),
    sub: [t(`enums.criticality.${e.criticality}`), e.since ? t("baseDash.f.since", { days: daysBetween(String(e.since).slice(0, 10), today) }) : null].filter(Boolean).join(" · ") });
  for (const w of focus.urgent as R[]) items.push({ key: `w-${w.id}`, kind: "intervention", href: `${base}?tab=demandes&q=${encodeURIComponent(String(w.code))}`, cta: t("baseDash.cta.handle"),
    title: `${String(w.code)} · ${String(w.title)}`, sub: `${t(`enums.woPriority.${w.priority}`)} · ${t(`enums.woStatus.${w.status}`)} · ${d(String(w.reported_at))}` });
  for (const m of focus.pm as R[]) items.push({ key: `m-${m.id}`, kind: "maintenance", href: `/biomedical/equipment/${m.equipment_id}`, cta: t("baseDash.cta.plan"),
    title: t("baseDash.f.pm", { code: String(m.code), label: String(m.label) }), sub: t("baseDash.f.pmSub", { date: d(String(m.due)), days: daysBetween(String(m.due), today) }) });
  for (const x of focus.tools as R[]) {
    const late = String(x.due) < today;
    items.push({ key: `t-${x.id}`, kind: late ? "risk" : "po", href: `/biomedical/tools/${x.id}`, cta: t("baseDash.cta.open"),
      title: t(late ? "baseDash.f.toolExpired" : "baseDash.f.toolSoon", { code: String(x.code), name: String(x.designation) }), sub: d(String(x.due)) });
  }
  if (focus.lowStock > 0) items.push({ key: "stock", kind: "po", href: `${base}?tab=stock`, cta: t("baseDash.cta.see"),
    title: t("baseDash.f.stock", { n: focus.lowStock }), sub: t("baseDash.f.stockSub") });

  return (
    <div className="mb-6">
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("baseDash.availability", { year })} value={pct(k.availability)} href={`${base}?tab=parc`}
          sub={t("baseDash.availabilitySub", { target: pct(target), n: k.equipmentCount })}
          trend={k.down > 0 ? { text: t("baseDash.down", { n: k.down }), tone: "danger" } : null}>
          <Ring value={k.availability ?? 0} max={1} label={t("baseDash.availabilityRing", { v: pct(k.availability), target: pct(target) })} />
        </StatTile>
        <StatTile label={t("baseDash.orders")} value={fmt.number(k.openOrders)} href={`${base}?tab=demandes`}
          sub={t("baseDash.ordersSub", { n: focus.urgent.length })}
          trend={k.lateOrders > 0 ? { text: t("baseDash.late", { n: k.lateOrders }), tone: "warn" } : null} />
        <StatTile label={t("baseDash.preventive", { year })} value={pct(k.preventiveRate)} href={`${base}?tab=planning`}
          sub={t("baseDash.preventiveSub", { done: k.preventiveDone })}
          trend={k.preventiveLate > 0 ? { text: t("baseDash.pmLate", { n: k.preventiveLate }), tone: "warn" } : null}>
          <Ring value={k.preventiveRate ?? 0} max={1} label={t("baseDash.preventiveRing", { v: pct(k.preventiveRate) })} />
        </StatTile>
        <StatTile label={t("baseDash.budget", { year })} value={pct(used)} href={`${base}?tab=budget`}
          sub={`${money(budget.actual.toString())} / ${money(budget.planned.toString())}`}
          trend={used !== null && used > 1 ? { text: t("baseDash.overBudget"), tone: "danger" } : null}>
          {used !== null && <Ring value={Math.min(used, 1)} max={1} label={t("baseDash.budgetRing", { v: pct(used) })} />}
        </StatTile>
      </div>
      <Panel id="base-a-faire" title={t("baseDash.focus")}>
        {items.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
            <p className="font-medium">{t("baseDash.allClear")}</p></div>
        ) : (
          <ol className="space-y-2">{items.slice(0, 10).map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
        )}
      </Panel>
    </div>
  );
}
