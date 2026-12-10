import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, MiniBars, Panel, Ring, StatTile, type FocusKind } from "@/components/today/dashboard";
import { lastMonths } from "@/lib/domain/today";

type R = Record<string, unknown>;
const USE_MONTHS = 12;

/**
 * Fiche protocole — tableau de bord (2026-12-10) : points de contrôle (dont mesures et obligatoires), utilisation sur 12 mois,
 * part des checklists avec au moins un point non conforme ; « À faire maintenant » = protocole vide, mesure sans critère chiffré,
 * checklists incomplètes, point le plus souvent non conforme.
 */
export async function ProtocolDashboard({ p, items, uses, failing, today, manage }: {
  p: R; items: R[]; uses: R[]; failing: R[]; today: string; manage: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (iso: string) => fmt.dateTime(new Date(`${iso.slice(0, 10)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const pct = (v: number | null) => (v === null ? "—" : fmt.number(v, { style: "percent", maximumFractionDigits: 0 }));
  const measures = items.filter((i) => i.kind === "mesure");
  const required = items.filter((i) => i.required).length;
  const noCriterion = measures.filter((i) => i.min_value === null && i.max_value === null);
  const withNok = uses.filter((u) => Number(u.nok) > 0).length;
  const nokRate = uses.length ? withNok / uses.length : null;
  const incomplete = uses.filter((u) => Number(u.missing) > 0 && (u.status === "brouillon"));

  const months = lastMonths(today, USE_MONTHS);
  const perMonth = months.map((m) => uses.filter((u) => String(u.started_on ?? "").slice(0, 7) === m).length);
  const monthLabel = (m: string) => fmt.dateTime(new Date(`${m}-15T12:00:00Z`), { month: "short", year: "numeric", timeZone: "UTC" });

  const focus: { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string }[] = [];
  if (items.length === 0) focus.push({ key: "empty", kind: "action", href: "#points", cta: t(manage ? "protocolDash.cta.add" : "protocolDash.cta.see"),
    title: t("protocolDash.f.empty"), sub: t("protocolDash.f.emptySub") });
  for (const i of noCriterion.slice(0, 3)) focus.push({ key: `c-${i.id}`, kind: "action", href: "#points", cta: t("protocolDash.cta.fix"),
    title: t("protocolDash.f.noCriterion", { label: String(i.label) }), sub: t("protocolDash.f.noCriterionSub") });
  for (const u of incomplete.slice(0, 3)) focus.push({ key: `u-${u.id}`, kind: "intervention", href: `/biomedical/interventions/${u.intervention_id}`, cta: t("protocolDash.cta.complete"),
    title: t("protocolDash.f.incomplete", { code: String(u.code), n: Number(u.missing) }), sub: [u.equipment_code, u.started_on ? d(String(u.started_on)) : null].filter(Boolean).join(" · ") });
  if (failing[0]) focus.push({ key: "fail", kind: "risk", href: "#utilisations", cta: t("protocolDash.cta.see"),
    title: t("protocolDash.f.failing", { label: String(failing[0].label), n: Number(failing[0].n) }), sub: t("protocolDash.f.failingSub") });

  return (
    <div className="mb-6">
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <StatTile label={t("protocolDash.items")} value={fmt.number(items.length)} href="#points"
          sub={t("protocolDash.itemsSub", { measures: measures.length, required })}
          trend={items.length === 0 ? { text: t("protocolDash.emptyTrend"), tone: "warn" } : null} />
        <StatTile label={t("protocolDash.uses", { n: USE_MONTHS })} value={fmt.number(perMonth.reduce((a, b) => a + b, 0))} href="#utilisations"
          sub={uses[0]?.started_on ? t("protocolDash.lastUse", { date: d(String(uses[0].started_on)), total: uses.length }) : t("protocolDash.neverUsed")}>
          <div className="mt-2"><MiniBars label={t("protocolDash.usesChart", { n: USE_MONTHS })}
            points={months.map((m, i) => ({ key: m, label: monthLabel(m), value: perMonth[i]!, title: `${monthLabel(m)} : ${perMonth[i]}` }))} /></div>
        </StatTile>
        <StatTile label={t("protocolDash.nok")} value={pct(nokRate)} href="#utilisations"
          sub={t("protocolDash.nokSub", { n: withNok, total: uses.length })}
          trend={withNok > 0 ? { text: t("protocolDash.nokTrend", { n: withNok }), tone: "danger" } : null}>
          {nokRate !== null && <Ring value={nokRate} max={1} label={t("protocolDash.nokRing", { v: pct(nokRate) })} />}
        </StatTile>
      </div>
      <Panel id="protocole-a-faire" title={t("protocolDash.focus")}>
        {focus.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
            <p className="font-medium">{p.active ? t("protocolDash.allClear") : t("gmao.ref.inactive")}</p></div>
        ) : <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>}
      </Panel>
    </div>
  );
}
