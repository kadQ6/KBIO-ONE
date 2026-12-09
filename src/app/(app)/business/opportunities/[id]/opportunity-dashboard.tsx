import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Legend, Panel, Ring, Segments, StatTile, type FocusKind, type Tone } from "@/components/today/dashboard";
import type { Tx } from "@/lib/db";
import { OPEN_STAGES, RFQ_SUPPLIER_STATUSES, type OpportunityStage } from "@/lib/domain/business";
import { daysBetween } from "@/lib/domain/today";
import { isoDay } from "@/lib/utils";

type R = Record<string, unknown>;

/** Statuts fournisseurs : gris (à envoyer), accent (en attente), avertissement (relancée), ok (a répondu), danger (décliné). */
const SUP_CLASS: Record<(typeof RFQ_SUPPLIER_STATUSES)[number], string> = {
  a_envoyer: "bg-muted/40", envoyee: "bg-accent/60", relancee: "bg-warn", repondu: "bg-ok", decline: "bg-danger",
};

/** Compteurs du dossier commercial, lus sous RLS. */
export async function loadOpportunityDashboard(tx: Tx, id: string) {
  const [c] = await tx`SELECT
      (SELECT count(*)::int FROM requirements WHERE opportunity_id = ${id}) AS reqs,
      (SELECT count(*)::int FROM rfqs WHERE opportunity_id = ${id}) AS rfqs,
      (SELECT count(*)::int FROM supplier_quotes WHERE opportunity_id = ${id}) AS quotes,
      (SELECT count(*)::int FROM comparison_matches m JOIN requirements r ON r.id = m.requirement_id WHERE r.opportunity_id = ${id} AND m.validated) AS matches,
      (SELECT count(*)::int FROM proposal_versions v JOIN proposals p ON p.id = v.proposal_id WHERE p.opportunity_id = ${id}) AS versions,
      (SELECT count(*)::int FROM proposal_versions v JOIN proposals p ON p.id = v.proposal_id WHERE p.opportunity_id = ${id} AND v.status = 'validee') AS validated,
      (SELECT max(changed_at)::date::text FROM opportunity_stage_history WHERE opportunity_id = ${id}) AS stage_since`;
  const suppliers = await tx`SELECT s.status, count(*)::int AS n FROM rfq_suppliers s JOIN rfqs r ON r.id = s.rfq_id
    WHERE r.opportunity_id = ${id} GROUP BY 1`;
  const lateRfqs = await tx`SELECT r.title, r.due_date::text AS due,
      (SELECT count(*)::int FROM rfq_suppliers s WHERE s.rfq_id = r.id AND s.status IN ('envoyee','relancee')) AS waiting
    FROM rfqs r WHERE r.opportunity_id = ${id} AND r.status = 'envoyee' AND r.due_date < current_date
      AND EXISTS (SELECT 1 FROM rfq_suppliers s WHERE s.rfq_id = r.id AND s.status IN ('envoyee','relancee'))
    ORDER BY r.due_date LIMIT 5`;
  return { c: c as R, suppliers: suppliers as R[], lateRfqs: lateRfqs as R[] };
}

/**
 * Fiche opportunité — tableau de bord (2026-12-09) : étape et avancement, montant pondéré (jamais inventé : « — » si montant ou probabilité manquent),
 * date limite, réponses fournisseurs ; « À faire maintenant » = décision Go/No-Go, échéances, relances, pièces du dossier manquantes pour l'étape
 * atteinte, conversion en projet. Données réelles (RLS) uniquement.
 */
export async function OpportunityDashboard({ id, o, dash, today, canEdit }: {
  id: string; o: R; dash: Awaited<ReturnType<typeof loadOpportunityDashboard>>; today: string; canEdit: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const { c } = dash;
  const stage = String(o.stage) as OpportunityStage;
  const base = `/business/opportunities/${id}`;
  const open = (OPEN_STAGES as string[]).includes(stage);
  const idx = OPEN_STAGES.indexOf(stage);
  const reached = (s: OpportunityStage) => !open || idx >= OPEN_STAGES.indexOf(s);
  const money = (v: number) => fmt.number(v, { style: "currency", currency: String(o.currency), maximumFractionDigits: 0 });
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const when = (iso: string) => {
    const diff = daysBetween(today, iso);
    return diff < 0 ? t("businessDash.lateBy", { days: -diff }) : diff === 0 ? t("common.today") : t("common.inDays", { days: diff });
  };

  const amount = o.estimated_amount === null || o.estimated_amount === undefined ? null : Number(o.estimated_amount);
  const prob = o.probability === null || o.probability === undefined ? null : Number(o.probability);
  const deadline = o.deadline ? isoDay(o.deadline) : null;
  const dlDiff = deadline ? daysBetween(today, deadline) : null;
  const nextDate = o.next_action_date ? isoDay(o.next_action_date) : null;
  const sup = RFQ_SUPPLIER_STATUSES.map((s) => ({ key: s, n: Number(dash.suppliers.find((x) => x.status === s)?.n ?? 0) }));
  const supTotal = sup.reduce((s, x) => s + x.n, 0);
  const answered = sup.find((x) => x.key === "repondu")!.n;
  const since = c.stage_since ? daysBetween(String(c.stage_since), today) : null;

  // Pièces du dossier, vérifiées sur les données ; chacune n'est due qu'à partir de l'étape indiquée.
  type Step = { key: string; ok: boolean; from: OpportunityStage; kind: FocusKind; href: string; cta: string };
  const steps: Step[] = [
    { key: "amount", ok: amount !== null && prob !== null, from: "qualifie", kind: "business", href: `${base}?tab=synthese#opportunite-fiche`, cta: t("opportunityDash.cta.fill") },
    { key: "requirements", ok: Number(c.reqs) > 0, from: "consultation", kind: "action", href: `${base}?tab=besoins`, cta: t("opportunityDash.cta.add") },
    { key: "suppliers", ok: supTotal > 0, from: "consultation", kind: "po", href: `${base}?tab=consultation`, cta: t("opportunityDash.cta.consult") },
    { key: "quotes", ok: Number(c.quotes) > 0, from: "chiffrage", kind: "po", href: `${base}?tab=devis`, cta: t("opportunityDash.cta.add") },
    { key: "comparison", ok: Number(c.matches) > 0, from: "chiffrage", kind: "action", href: `${base}?tab=comparatif`, cta: t("opportunityDash.cta.compare") },
    { key: "offer", ok: Number(c.validated) > 0, from: "chiffrage", kind: "business", href: `${base}?tab=offre`, cta: t("opportunityDash.cta.validate") },
  ];
  const okSteps = steps.filter((s) => s.ok).length;

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const focus: Focus[] = [];
  if (open) {
    if (stage === "go_nogo" && !o.go_decision) focus.push({ key: "gonogo", kind: "gonogo", title: t("opportunityDash.goNoGo"), sub: t("opportunityDash.goNoGoSub"), href: `${base}?tab=synthese`, cta: t("opportunityDash.cta.decide") });
    if (deadline && dlDiff !== null && dlDiff <= 7) focus.push({ key: "deadline", kind: "milestone", title: t("opportunityDash.deadlineFocus", { date: d(deadline) }), sub: when(deadline), href: `${base}?tab=synthese#opportunite-fiche`, cta: t("opportunityDash.cta.open") });
    if (nextDate && nextDate < today) focus.push({ key: "next", kind: "action", title: String(o.next_action ?? t("fields.next_action")), sub: when(nextDate), href: `${base}?tab=synthese#opportunite-fiche`, cta: t("opportunityDash.cta.update") });
    for (const r of dash.lateRfqs) focus.push({ key: `rfq-${r.title}-${r.due}`, kind: "po", title: t("opportunityDash.rfqLate", { title: String(r.title) }), sub: `${t("opportunityDash.waiting", { n: Number(r.waiting) })} · ${when(String(r.due))}`, href: `${base}?tab=consultation`, cta: t("opportunityDash.cta.remind") });
    for (const s of steps) if (!s.ok && reached(s.from)) focus.push({ key: s.key, kind: s.kind, title: t(`opportunityDash.step.${s.key}`), sub: t(`opportunityDash.why.${s.key}`), href: s.href, cta: s.cta });
  } else if (stage === "gagne" && !o.project_id && canEdit) {
    focus.push({ key: "convert", kind: "business", title: t("opportunityDash.convert"), sub: t("opportunityDash.convertSub"), href: `${base}?tab=synthese`, cta: t("opportunityDash.cta.convert") });
  }

  const dlTone: Tone | null = dlDiff === null || !open ? null : dlDiff < 0 ? "danger" : dlDiff <= 7 ? "warn" : null;

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("opportunityDash.stage")} value={t(`enums.opportunityStage.${stage}`)}
          sub={since !== null ? t("opportunityDash.since", { days: since }) : t("opportunityDash.noHistory")}
          trend={o.go_decision ? { text: t(`enums.goDecision.${o.go_decision}`), tone: o.go_decision === "go" ? "ok" : "danger" } : null}>
          {open ? <Ring value={idx + 1} max={OPEN_STAGES.length} label={t("opportunityDash.stageRing", { n: idx + 1, total: OPEN_STAGES.length })} /> : null}
        </StatTile>
        <StatTile label={t("opportunityDash.weighted")} value={amount !== null && prob !== null ? money(amount * prob / 100) : "—"}
          sub={amount !== null || prob !== null
            ? t("opportunityDash.weightedSub", { amount: amount !== null ? money(amount) : "—", prob: prob !== null ? `${prob} %` : "—" })
            : t("opportunityDash.noAmount")} />
        <StatTile label={t("opportunityDash.deadline")} value={deadline ? d(deadline) : "—"}
          sub={nextDate ? t("opportunityDash.nextAction", { date: d(nextDate) }) : t("opportunityDash.noNextAction")}
          trend={dlTone && deadline ? { text: when(deadline), tone: dlTone } : null} />
        <StatTile label={t("opportunityDash.answers")} value={supTotal ? `${answered}/${supTotal}` : "—"} href={`${base}?tab=consultation`}
          sub={t("opportunityDash.answersSub", { quotes: Number(c.quotes), reqs: Number(c.reqs) })}>
          {supTotal ? <Ring value={answered} max={supTotal} label={t("opportunityDash.answersRing", { ok: answered, total: supTotal })} /> : null}
        </StatTile>
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="opportunite-a-faire" title={t("opportunityDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{open ? t("opportunityDash.allClear") : t("opportunityDash.closed")}</p></div>
          ) : (
            <ol className="space-y-2">
              {focus.slice(0, 5).map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}
            </ol>
          )}
          {focus.length > 5 && <p className="mt-2 text-xs text-muted">{t("opportunityDash.more", { n: focus.length - 5 })}</p>}
        </Panel>
        <Panel id="opportunite-dossier" title={t("opportunityDash.file", { ok: okSteps, total: steps.length })} className="lg:col-span-2">
          <ul className="mb-4 space-y-1.5 text-sm">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span aria-hidden className={s.ok ? "text-ok" : "text-muted"}>{s.ok ? "✓" : "○"}</span>
                <a href={s.href} className="hover:underline">{t(`opportunityDash.step.${s.key}`)}</a>
                <span className="sr-only">{s.ok ? t("opportunityDash.done") : t("opportunityDash.todo")}</span>
              </li>
            ))}
          </ul>
          <h3 className="mb-2 text-xs font-medium text-muted">{t("opportunityDash.suppliers")}</h3>
          {supTotal === 0 ? <p className="text-sm text-muted">{t("opportunityDash.noSuppliers")}</p> : <>
            <Segments label={t("opportunityDash.suppliersChart")} parts={sup.map((s) => ({ key: s.key, value: s.n, className: SUP_CLASS[s.key], title: `${t(`enums.rfqSupplierStatus.${s.key}`)} : ${s.n}` }))} />
            <Legend items={sup.filter((s) => s.n > 0).map((s) => ({ label: `${t(`enums.rfqSupplierStatus.${s.key}`)} (${s.n})`, className: SUP_CLASS[s.key] }))} />
          </>}
        </Panel>
      </div>
    </>
  );
}
