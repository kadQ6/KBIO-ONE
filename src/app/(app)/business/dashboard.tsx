import Link from "next/link";
import { currencyRef } from "@/lib/queries/currency-ref";
import { getFormatter, getTimeZone, getTranslations } from "next-intl/server";
import { Chip, FocusItem, Legend, Panel, Ring, Segments, StatTile, type FocusKind } from "@/components/today/dashboard";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { OPEN_STAGES } from "@/lib/domain/business";
import { addDays, daysBetween, mainCurrency, monthBounds } from "@/lib/domain/today";
import { cn } from "@/lib/utils";

/** Une seule teinte (accent), du plus clair (détectée) au plus foncé (négociation). */
const STAGE_RAMP = ["bg-accent/25", "bg-accent/35", "bg-accent/45", "bg-accent/55", "bg-accent/70", "bg-accent/85", "bg-accent"];

/**
 * Business › Tableau de bord (2026-12-08) : pipeline pondéré, flux d'opportunités, transformation sur 12 mois,
 * offres en attente, ce qui est à faire maintenant, entonnoir par étape et prochaines échéances. Données réelles (RLS) uniquement.
 */
/** Périmètre global : entité et pays de l'opportunité. */
export async function BusinessDashboard({ scope = {} }: { scope?: { entity?: string | null; country?: string | null } } = {}) {
  const ccyRef = await currencyRef(scope.entity ?? null);
  const t = await getTranslations();
  const fmt = await getFormatter();
  const timeZone = await getTimeZone();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const mb = monthBounds(today);
  const stages = OPEN_STAGES as string[];

  const data = await dbAsCurrentUser(async (tx) => {
    const inScope = tx`${scope.entity ? tx`o.legal_entity_id = ${scope.entity}` : tx`true`} AND ${scope.country ? tx`o.country = ${scope.country}` : tx`true`}`;
    const byStage = await tx`SELECT stage::text AS stage, currency, count(*)::int AS n,
        coalesce(sum(estimated_amount), 0)::text AS total,
        coalesce(sum(estimated_amount * coalesce(probability, 0) / 100.0), 0)::text AS weighted,
        count(*) FILTER (WHERE estimated_amount IS NULL)::int AS no_amount,
        count(*) FILTER (WHERE probability IS NULL)::int AS no_prob
      FROM opportunities o WHERE archived_at IS NULL AND stage::text IN ${tx(stages)} AND ${inScope} GROUP BY 1, 2`;
    const [flow] = await tx`SELECT
        count(*) FILTER (WHERE created_at >= ${mb.monthStart}::date)::int AS new_month,
        count(*) FILTER (WHERE created_at >= ${mb.prevStart}::date AND created_at < ${addDays(mb.prevSameDay, 1)}::date)::int AS new_prev
      FROM opportunities o WHERE archived_at IS NULL AND ${inScope}`;
    // Transformation : dernière clôture de chaque opportunité sur 12 mois glissants
    const [conv] = await tx`SELECT count(*) FILTER (WHERE x.to_stage = 'gagne')::int AS won, count(*)::int AS closed
      FROM (SELECT DISTINCT ON (h.opportunity_id) h.opportunity_id, h.to_stage::text AS to_stage
            FROM opportunity_stage_history h JOIN opportunities o ON o.id = h.opportunity_id
            WHERE h.to_stage IN ('gagne','perdu','abandonne') AND h.changed_at >= now() - interval '12 months' AND o.archived_at IS NULL AND ${inScope}
            ORDER BY h.opportunity_id, h.changed_at DESC) x`;
    const goNoGo = await tx`SELECT id, title, deadline::text FROM opportunities o
      WHERE archived_at IS NULL AND ${inScope} AND stage = 'go_nogo' AND go_decision IS NULL ORDER BY deadline NULLS LAST, created_at LIMIT 20`;
    const deadlines = await tx`SELECT id, title, deadline::text, stage::text AS stage FROM opportunities o
      WHERE archived_at IS NULL AND ${inScope} AND stage::text IN ${tx(stages)} AND deadline <= current_date + 7 ORDER BY deadline LIMIT 20`;
    const lateNext = await tx`SELECT id, title, next_action, next_action_date::text FROM opportunities o
      WHERE archived_at IS NULL AND ${inScope} AND stage::text IN ${tx(stages)} AND next_action_date < current_date ORDER BY next_action_date LIMIT 20`;
    // Consultations dont la date de réponse est dépassée et où des fournisseurs n'ont pas répondu
    const lateRfq = await tx`SELECT r.id, r.title, r.due_date::text, o.id AS opp_id, o.title AS opp_title,
        (SELECT count(*)::int FROM rfq_suppliers s WHERE s.rfq_id = r.id AND s.status IN ('envoyee','relancee')) AS waiting
      FROM rfqs r JOIN opportunities o ON o.id = r.opportunity_id
      WHERE o.archived_at IS NULL AND ${inScope} AND r.status = 'envoyee' AND r.due_date < current_date
        AND EXISTS (SELECT 1 FROM rfq_suppliers s WHERE s.rfq_id = r.id AND s.status IN ('envoyee','relancee'))
      ORDER BY r.due_date LIMIT 20`;
    const upcoming = await tx`SELECT id, kind, title, due::text AS due, opp_id FROM (
        SELECT o.id, 'deadline' AS kind, o.title, o.deadline AS due, o.id AS opp_id FROM opportunities o
          WHERE o.archived_at IS NULL AND ${inScope} AND o.stage::text IN ${tx(stages)} AND o.deadline BETWEEN current_date AND current_date + 30
        UNION ALL
        SELECT o.id, 'next_action', coalesce(o.next_action, o.title), o.next_action_date, o.id FROM opportunities o
          WHERE o.archived_at IS NULL AND ${inScope} AND o.stage::text IN ${tx(stages)} AND o.next_action_date BETWEEN current_date AND current_date + 30
        UNION ALL
        SELECT r.id, 'rfq', r.title, r.due_date, r.opportunity_id FROM rfqs r JOIN opportunities o ON o.id = r.opportunity_id
          WHERE o.archived_at IS NULL AND ${inScope} AND r.status = 'envoyee' AND r.due_date BETWEEN current_date AND current_date + 30
      ) x ORDER BY due, title LIMIT 8`;
    return { byStage, flow, conv, goNoGo, deadlines, lateNext, lateRfq, upcoming };
  });

  const money = (v: number, ccy: string) => fmt.number(v, { style: "currency", currency: ccy, maximumFractionDigits: 0 });
  const compact = (v: number, ccy: string) => fmt.number(v, { style: "currency", currency: ccy, notation: "compact", maximumFractionDigits: 1 });
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });
  const when = (iso: string) => {
    const diff = daysBetween(today, iso);
    return diff < 0 ? t("businessDash.lateBy", { days: -diff }) : diff === 0 ? t("common.today") : t("common.inDays", { days: diff });
  };

  const rows = data.byStage.map((r) => ({ stage: String(r.stage), currency: String(r.currency), n: Number(r.n), total: Number(r.total),
    weighted: Number(r.weighted), noAmount: Number(r.no_amount), noProb: Number(r.no_prob) }));
  const openN = rows.reduce((s, r) => s + r.n, 0);
  const noAmount = rows.reduce((s, r) => s + r.noAmount, 0);
  const noProb = rows.reduce((s, r) => s + r.noProb, 0);
  // Devise principale : celle du plus gros montant total ouvert ; jamais d'addition entre devises
  const main = mainCurrency(rows.map((r) => ({ currency: r.currency, amount: r.total })), ccyRef);
  const ccy = main.currency;
  const inCcy = rows.filter((r) => r.currency === ccy);
  const weighted = inCcy.reduce((s, r) => s + r.weighted, 0);
  const stageVals = stages.map((s, i) => {
    const xs = rows.filter((r) => r.stage === s);
    return { stage: s, i, n: xs.reduce((a, r) => a + r.n, 0), total: xs.filter((r) => r.currency === ccy).reduce((a, r) => a + r.total, 0),
      weighted: xs.filter((r) => r.currency === ccy).reduce((a, r) => a + r.weighted, 0) };
  });
  const maxN = Math.max(...stageVals.map((s) => s.n), 0);
  const pending = stageVals.filter((s) => s.stage === "offre_envoyee" || s.stage === "negociation");
  const pendingN = pending.reduce((a, s) => a + s.n, 0), pendingAmount = pending.reduce((a, s) => a + s.total, 0);

  const newMonth = Number(data.flow?.new_month ?? 0), newPrev = Number(data.flow?.new_prev ?? 0);
  const won = Number(data.conv?.won ?? 0), closed = Number(data.conv?.closed ?? 0);
  const rate = closed > 0 ? Math.round((won / closed) * 100) : null;

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string; sort: number };
  const focusAll: Focus[] = [
    ...data.goNoGo.map((o) => ({ key: `go-${o.id}`, kind: "gonogo" as const, title: String(o.title), href: `/business/opportunities/${o.id}`,
      cta: t("today.dash.cta.decide"), sort: 0, sub: [t("today.decisionKind.gonogo"), o.deadline ? `${t("businessDash.deadline")} ${when(String(o.deadline))}` : null].filter(Boolean).join(" · ") })),
    ...data.deadlines.map((o) => ({ key: `dl-${o.id}`, kind: "business" as const, title: String(o.title), href: `/business/opportunities/${o.id}?tab=offre`,
      cta: t("common.open"), sort: 1, sub: `${t("today.businessKind.deadline")} · ${d(String(o.deadline))} · ${when(String(o.deadline))}` })),
    ...data.lateRfq.map((r) => ({ key: `rfq-${r.id}`, kind: "business" as const, title: `${r.title} · ${r.opp_title}`, href: `/business/opportunities/${r.opp_id}?tab=consultation`,
      cta: t("today.dash.cta.remind"), sort: 2, sub: t("businessDash.rfqLate", { n: Number(r.waiting), when: when(String(r.due_date)) }) })),
    ...data.lateNext.map((o) => ({ key: `na-${o.id}`, kind: "action" as const, title: String(o.next_action ?? o.title), href: `/business/opportunities/${o.id}`,
      cta: t("common.open"), sort: 3, sub: `${o.title} · ${when(String(o.next_action_date))}` })),
  ];
  const focus = focusAll.slice(0, 5);
  const kindDot: Record<string, string> = { deadline: "bg-accent", next_action: "bg-info", rfq: "bg-primary" };

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("businessDash.weighted")} href="/business?view=pipeline&layout=list"
          value={ccy ? compact(weighted, ccy) : "—"}
          sub={<>{ccy ? t("businessDash.weightedSub", { total: compact(inCcy.reduce((s, r) => s + r.total, 0), ccy) }) : t("businessDash.noAmount")}
            {main.others.length ? ` · ${t("today.dash.otherCurrencies", { list: main.others.join(", ") })}` : ""}
            {noAmount + noProb > 0 && <span className="block text-warn">{t("businessDash.missing", { amount: noAmount, prob: noProb })}</span>}</>}>
          {ccy && weighted > 0 && <>
            <Segments label={t("today.dash.pipelineChart")} parts={stageVals.map((s) => ({ key: s.stage, value: s.weighted, className: STAGE_RAMP[s.i] ?? "bg-accent",
              title: `${t(`enums.opportunityStage.${s.stage}`)} : ${money(s.weighted, ccy)}` }))} />
            <p className="mt-1.5 flex justify-between text-xs text-muted"><span>{t(`enums.opportunityStage.${stages[0]}`)}</span><span>{t(`enums.opportunityStage.${stages[stages.length - 1]}`)}</span></p>
          </>}
        </StatTile>

        <StatTile label={t("businessDash.open")} value={String(openN)} href="/business?view=pipeline"
          sub={t("businessDash.newMonth", { n: newMonth })}
          trend={newMonth + newPrev === 0 ? null : { text: t("businessDash.vsPrev", { diff: newMonth - newPrev > 0 ? `+${newMonth - newPrev}` : String(newMonth - newPrev) }), tone: newMonth >= newPrev ? "ok" : "neutral" }} />

        <StatTile label={t("businessDash.conversion")} value={rate === null ? "—" : `${rate} %`} href="/business?view=offres"
          sub={rate === null ? t("businessDash.conversionNone") : t("businessDash.conversionSub", { won, closed })}>
          {rate !== null && <Ring value={won} max={closed} label={t("businessDash.conversionRing", { won, closed })} />}
        </StatTile>

        <StatTile label={t("businessDash.pending")} value={String(pendingN)} href="/business?view=offres"
          sub={ccy && pendingAmount > 0 ? t("businessDash.pendingSub", { amount: compact(pendingAmount, ccy) }) : t("businessDash.pendingSubNone")} />
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel id="business-focus" title={t("businessDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("businessDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">
              {focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}
            </ol>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {data.goNoGo.length > 0 && <Chip href="/business?view=pipeline&layout=list&stage=go_nogo" label={t("today.decisionKind.gonogo")} count={data.goNoGo.length} tone="warn" />}
            {data.deadlines.length > 0 && <Chip href="/business?view=pipeline&layout=list" label={t("businessDash.chipDeadlines")} count={data.deadlines.length} tone="warn" />}
            {data.lateRfq.length > 0 && <Chip href="/business?view=consultations" label={t("businessDash.chipRfq")} count={data.lateRfq.length} tone="danger" />}
            {data.lateNext.length > 0 && <Chip href="/business?view=pipeline&layout=list" label={t("businessDash.chipNext")} count={data.lateNext.length} tone="danger" />}
          </div>
        </Panel>

        <Panel id="business-funnel" title={t("businessDash.funnel")} className="lg:col-span-2" link={{ href: "/business?view=pipeline", label: t("common.seeAll") }}>
          {openN === 0 ? <p className="text-sm text-muted">{t("business.emptyOpportunities")}</p> : (
            <ul className="space-y-2" aria-label={t("businessDash.funnelChart")}>
              {stageVals.map((s) => (
                <li key={s.stage} className="grid grid-cols-[6.5rem_1fr_auto] items-center gap-2 text-sm"
                  title={`${t(`enums.opportunityStage.${s.stage}`)} : ${s.n}${ccy && s.total > 0 ? ` · ${money(s.total, ccy)}` : ""}`}>
                  <Link href={`/business?view=pipeline&layout=list&stage=${s.stage}`} className="truncate text-muted hover:text-fg hover:underline">{t(`enums.opportunityStage.${s.stage}`)}</Link>
                  <span className="h-3 rounded-r bg-surface-2">
                    {s.n > 0 && <span className={cn("block h-3 rounded-r", STAGE_RAMP[s.i])} style={{ width: `${Math.max(4, (s.n / maxN) * 100)}%` }} />}
                  </span>
                  <span className="whitespace-nowrap text-right tabular-nums text-fg">{s.n}{ccy && s.total > 0 ? <span className="ml-1 text-xs text-muted">· {compact(s.total, ccy)}</span> : null}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel id="business-upcoming" title={t("businessDash.upcoming")}>
        {data.upcoming.length === 0 ? <p className="text-sm text-muted">{t("businessDash.upcomingEmpty")}</p> : <>
          <ul className="divide-y divide-border text-sm">
            {data.upcoming.map((x) => (
              <li key={`${x.kind}-${x.id}`} className="flex items-center gap-2 py-1.5">
                <span className={cn("h-2 w-2 shrink-0 rounded-full", kindDot[String(x.kind)])} aria-hidden />
                <span className="w-24 shrink-0 text-muted">{String(x.due) === today ? t("common.today") : d(String(x.due))}</span>
                <Link href={`/business/opportunities/${x.opp_id}`} className="min-w-0 truncate text-fg hover:underline">{String(x.title)}</Link>
                <span className="ml-auto shrink-0 text-xs text-muted">{t(`today.businessKind.${x.kind}`)}</span>
              </li>
            ))}
          </ul>
          <Legend items={(["deadline", "next_action", "rfq"] as const).map((k) => ({ label: t(`today.businessKind.${k}`), className: kindDot[k]! }))} />
        </>}
      </Panel>
    </>
  );
}
