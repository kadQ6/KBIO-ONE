import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Legend, MiniBars, Panel, Ring, Segments, StatTile, type FocusKind, type Tone } from "@/components/today/dashboard";
import type { Tx } from "@/lib/db/context";
import { D, type Decimal } from "@/lib/domain/money";
import { daysBetween } from "@/lib/domain/today";
import { isoDay } from "@/lib/utils";

type R = Record<string, unknown>;

/**
 * Salariés de l'entité absents de la paie (même règle que le préremplissage : actifs dans le mois, coût RH dans la devise),
 * historique des 6 paies précédentes de l'entité dans la même devise, rapprochement bancaire des paiements.
 */
export async function loadPayrollDashboard(tx: Tx, run: R) {
  const missing = await tx`SELECT p.id, p.full_name FROM hr_people p
    JOIN LATERAL (SELECT currency FROM hr_cost_rates c WHERE c.person_id = p.id AND c.effective_from <= ${String(run.period_iso)}::date
      ORDER BY c.effective_from DESC LIMIT 1) c ON c.currency = ${String(run.currency)}
    WHERE p.employer_entity_id = ${String(run.legal_entity_id)} AND p.archived_at IS NULL
      AND (p.start_on IS NULL OR p.start_on < (${String(run.period_iso)}::date + interval '1 month')) AND (p.end_on IS NULL OR p.end_on >= ${String(run.period_iso)}::date)
      AND NOT EXISTS (SELECT 1 FROM payroll_lines l WHERE l.run_id = ${String(run.id)} AND l.person_id = p.id)
    ORDER BY p.full_name`;
  const history = await tx`SELECT r.id, r.period::text AS period, r.reference, r.amount::text AS amount,
      (SELECT coalesce(sum(total_cost), 0)::text FROM payroll_lines WHERE run_id = r.id) AS cost,
      (SELECT count(*)::int FROM payroll_lines WHERE run_id = r.id) AS n
    FROM payroll_runs r WHERE r.legal_entity_id = ${String(run.legal_entity_id)} AND r.currency = ${String(run.currency)}
      AND r.period <= ${String(run.period_iso)}::date ORDER BY r.period DESC, r.created_at DESC LIMIT 7`;
  const [rec] = await tx`SELECT count(*)::int AS n, count(bt.id)::int AS reconciled FROM payroll_payments pp
    LEFT JOIN bank_transactions bt ON bt.payroll_payment_id = pp.id WHERE pp.run_id = ${String(run.id)}`;
  return { missing: missing as R[], history: (history as R[]).reverse(), payments: Number(rec?.n ?? 0), reconciled: Number(rec?.reconciled ?? 0) };
}

/**
 * Fiche paie — tableau de bord (2026-12-10) : coût employeur (évolution vs paie précédente, 6 dernières paies), net versé (lignes renseignées),
 * payé (anneau du montant à décaisser), reste à payer (échéance) ; « À faire maintenant » = détailler, ajouter les salariés absents,
 * renseigner les nets, expliquer l'écart détail/montant, affecter le hors-projet, payer, rapprocher ; cycle de la paie et structure du coût.
 */
export async function PayrollDashboard({ run, lines, offProject, dash, today, canEdit }: {
  run: R; lines: R[]; offProject: Decimal; dash: Awaited<ReturnType<typeof loadPayrollDashboard>>; today: string; canEdit: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const ccy = String(run.currency);
  const money = (v: number) => fmt.number(v, { style: "currency", currency: ccy });
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const monthOf = (iso: string, style: "short" | "long" = "long") => fmt.dateTime(new Date(`${iso.slice(0, 7)}-15T12:00:00Z`), { month: style, ...(style === "long" ? { year: "numeric" } : {}), timeZone: "UTC" });

  const sum = (k: string) => lines.reduce((a, l) => a.plus(String(l[k] ?? 0)), D(0));
  const gross = sum("gross_salary"), charges = sum("employer_charges"), other = sum("other_costs"), cost = sum("total_cost"), net = sum("net_pay");
  const withNet = lines.filter((l) => l.net_pay !== null).length;
  const amount = D(String(run.amount)), paid = D(String(run.paid));
  const open = amount.minus(paid);
  const gap = net.plus(charges).minus(amount);
  const gapKnown = lines.length > 0 && withNet === lines.length;
  const hasGap = gapKnown && gap.abs().gt(1);
  const due = run.due_date ? isoDay(run.due_date) : null;
  const dueDiff = due ? daysBetween(today, due) : null;
  const late = open.gt(0) && dueDiff !== null && dueDiff < 0;
  const prev = [...dash.history].reverse().find((h) => h.id !== run.id && Number(h.n) > 0 && String(h.period) < String(run.period_iso));
  const prevCost = prev ? Number(prev.cost) : null;
  const delta = prevCost && prevCost > 0 && lines.length ? Math.round(((cost.toNumber() - prevCost) / prevCost) * 100) : null;
  const points = dash.history.map((h) => ({ key: String(h.id), label: monthOf(String(h.period), "short"), value: Number(h.n) > 0 ? Number(h.cost) : 0,
    title: `${monthOf(String(h.period))} : ${Number(h.n) > 0 ? money(Number(h.cost)) : t("finance.payroll.notDetailed")}` }));
  const unreconciled = dash.payments - dash.reconciled;

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const focus: Focus[] = [];
  if (lines.length === 0) focus.push({ key: "detail", kind: "action", title: t("payrollDash.f.detail"), sub: t("payrollDash.f.detailSub"), href: "#paie-lignes", cta: t("payrollDash.cta.prefill") });
  else if (dash.missing.length) focus.push({ key: "missing", kind: "action", title: t("payrollDash.f.missing", { n: dash.missing.length }),
    sub: dash.missing.slice(0, 3).map((m) => String(m.full_name)).join(", ") + (dash.missing.length > 3 ? "…" : ""), href: "#paie-lignes", cta: t("payrollDash.cta.prefill") });
  if (lines.length && withNet < lines.length) focus.push({ key: "net", kind: "action", title: t("payrollDash.f.net", { n: lines.length - withNet }), sub: t("payrollDash.f.netSub"), href: "#paie-lignes", cta: t("payrollDash.cta.fill") });
  if (hasGap) focus.push({ key: "gap", kind: "risk", title: t("payrollDash.f.gap", { gap: money(gap.toNumber()) }), sub: t("payrollDash.f.gapSub", { detail: money(net.plus(charges).toNumber()), amount: money(amount.toNumber()) }), href: "#paie-lignes", cta: t("payrollDash.cta.check") });
  if (offProject.gt(0)) focus.push({ key: "off", kind: "action", title: t("payrollDash.f.off", { amount: money(offProject.toNumber()) }), sub: t("payrollDash.f.offSub"), href: "/resources?tab=hr", cta: t("payrollDash.cta.allocate") });
  if (open.gt(0) && canEdit) focus.push({ key: "pay", kind: late ? "receivable" : "po", title: t("payrollDash.f.pay", { amount: money(open.toNumber()) }),
    sub: due ? (late ? t("payrollDash.lateBy", { days: -dueDiff! }) : t("payrollDash.dueOn", { date: d(due) })) : t("payrollDash.noDue"), href: "/finance?view=paie&mode=versements", cta: t("payrollDash.cta.pay") });
  if (unreconciled > 0) focus.push({ key: "bank", kind: "action", title: t("payrollDash.f.bank", { n: unreconciled }), sub: t("payrollDash.f.bankSub"), href: "/finance?view=banque", cta: t("payrollDash.cta.reconcile") });

  const steps = [
    { key: "detailed", ok: lines.length > 0 },
    { key: "complete", ok: lines.length > 0 && dash.missing.length === 0 },
    { key: "nets", ok: gapKnown },
    { key: "consistent", ok: gapKnown && !hasGap },
    { key: "allocated", ok: lines.length > 0 && offProject.lte(0) },
    { key: "paid", ok: open.lte(0) },
    ...(dash.payments > 0 ? [{ key: "reconciled", ok: unreconciled === 0 }] : []),
  ];
  const okSteps = steps.filter((s) => s.ok).length;
  const parts = [
    { key: "gross", value: gross.toNumber(), className: "bg-accent", label: t("finance.payroll.lines.gross") },
    { key: "charges", value: charges.toNumber(), className: "bg-warn", label: t("finance.payroll.lines.charges") },
    { key: "other", value: other.toNumber(), className: "bg-muted/50", label: t("finance.payroll.lines.other") },
  ];
  const openTone: Tone | null = open.lte(0) ? "ok" : late ? "danger" : null;
  const amountN = amount.toNumber();

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("finance.payroll.lines.cost")} value={lines.length ? money(cost.toNumber()) : "—"}
          sub={lines.length ? t("finance.payroll.lines.costSub", { n: lines.length, charges: money(charges.toNumber()) }) : t("finance.payroll.notDetailed")}
          trend={delta !== null && prev ? { text: t("payrollDash.delta", { pct: `${delta > 0 ? "+" : ""}${delta}`, month: monthOf(String(prev.period)) }), tone: Math.abs(delta) >= 10 ? "warn" : "neutral" } : null}>
          {points.some((p) => p.value > 0) && points.length > 1 ? <div className="mt-2"><MiniBars points={points} label={t("payrollDash.historyChart", { currency: ccy })} /></div> : null}
        </StatTile>
        <StatTile label={t("finance.payroll.lines.net")} value={withNet ? money(net.toNumber()) : "—"} sub={t("finance.payroll.lines.netSub", { n: withNet, total: lines.length })}>
          {lines.length ? <Ring value={withNet} max={lines.length} label={t("payrollDash.netRing", { n: withNet, total: lines.length })} /> : null}
        </StatTile>
        <StatTile label={t("finance.payroll.paid")} value={money(paid.toNumber())} sub={t("payrollDash.paidSub", { amount: money(amountN), n: dash.payments })}
          trend={hasGap ? { text: t("finance.payroll.lines.gap", { gap: money(gap.toNumber()) }), tone: "warn" } : null}>
          {amountN > 0 ? <Ring value={Math.min(paid.toNumber(), amountN)} max={amountN} label={t("payrollDash.paidRing", { pct: Math.round((Math.min(paid.toNumber(), amountN) / amountN) * 100) })} /> : null}
        </StatTile>
        <StatTile label={t("finance.payroll.open")} value={money(Math.max(0, open.toNumber()))}
          sub={due ? t("payrollDash.dueOn", { date: d(due) }) : t("payrollDash.noDue")}
          trend={openTone ? { text: openTone === "ok" ? t("finance.payroll.lines.settled") : t("payrollDash.lateBy", { days: -dueDiff! }), tone: openTone } : null} />
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="paie-a-faire-fiche" title={t("payrollDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("payrollDash.allClear")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
        </Panel>
        <Panel id="paie-cycle" title={t("payrollDash.cycle", { ok: okSteps, total: steps.length })} className="lg:col-span-2">
          <ul className="mb-4 space-y-1.5 text-sm">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span aria-hidden className={s.ok ? "text-ok" : "text-muted"}>{s.ok ? "✓" : "○"}</span>
                <span>{t(`payrollDash.step.${s.key}`)}</span>
                <span className="sr-only">{s.ok ? t("invoiceDash.done") : t("invoiceDash.todo")}</span>
              </li>
            ))}
          </ul>
          {cost.gt(0) && <>
            <h3 className="mb-2 text-xs font-medium text-muted">{t("payrollDash.structure")}</h3>
            <Segments label={t("payrollDash.structureChart")} parts={parts.map((p) => ({ key: p.key, value: p.value, className: p.className, title: `${p.label} : ${money(p.value)}` }))} />
            <Legend items={parts.filter((p) => p.value > 0).map((p) => ({ label: `${p.label} (${money(p.value)} · ${Math.round((p.value / cost.toNumber()) * 100)} %)`, className: p.className }))} />
          </>}
        </Panel>
      </div>
    </>
  );
}
