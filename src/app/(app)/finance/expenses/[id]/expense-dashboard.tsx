import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Legend, MiniBars, Panel, Segments, StatTile, type FocusKind, type Tone } from "@/components/today/dashboard";
import type { Tx } from "@/lib/db/context";
import { vatIsLate, type VatRecoveryStatus } from "@/lib/domain/finance";
import { D } from "@/lib/domain/money";
import { daysBetween, lastMonths } from "@/lib/domain/today";
import { isoDay } from "@/lib/utils";

type R = Record<string, unknown>;
/** Une note soumise depuis plus de ce nombre de jours sans décision est signalée. */
export const EXPENSE_WAIT_DAYS = 30;
const CATEGORY_CLASS: Record<string, string> = { transport: "bg-accent", hebergement: "bg-accent/60", repas: "bg-warn", materiel: "bg-ok", autre: "bg-muted/50" };

/** Suivi de TVA et notes de la même personne sur 12 mois (projets visibles, RLS). */
export async function loadExpenseDashboard(tx: Tx, e: R) {
  const [vat] = await tx`SELECT status, declared_period, recovered_on::text AS recovered_on, notes FROM vat_recoveries WHERE expense_id = ${String(e.id)}`;
  const who = e.person_id ? tx`person_id = ${String(e.person_id)}` : e.employee_id ? tx`employee_id = ${String(e.employee_id)}` : null;
  const history = who ? await tx`SELECT to_char(spent_on, 'YYYY-MM') AS month, category, currency, status, count(*)::int AS n, sum(amount_ttc)::text AS amount
      FROM expenses WHERE ${who} AND spent_on >= (current_date - interval '12 months')::date AND status <> 'rejetee' GROUP BY 1, 2, 3, 4` : [];
  return { vat: (vat as R | undefined) ?? null, history: history as R[], hasPerson: !!who };
}

/**
 * Fiche note de frais — tableau de bord (2026-12-10) : montant TTC (HT + TVA, contre-valeur projet au taux daté), TVA récupérable (suivi,
 * retard), remboursement (décision, délai depuis la dépense), notes de la même personne sur 12 mois ; « À faire maintenant » = approuver,
 * rembourser, indiquer la personne, déclarer une TVA en retard, taux non daté ; cycle de la note et répartition par catégorie.
 */
export async function ExpenseDashboard({ e, dash, today, projectCurrency, canEdit }: {
  e: R; dash: Awaited<ReturnType<typeof loadExpenseDashboard>>; today: string; projectCurrency: string; canEdit: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const ccy = String(e.currency);
  const status = String(e.status);
  const money = (v: number, c = ccy) => fmt.number(v, { style: "currency", currency: c });
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const spent = isoDay(e.spent_on);
  const age = daysBetween(spent, today);
  const ttc = D(String(e.amount_ttc)), tax = D(String(e.tax_amount));
  const foreign = ccy !== projectCurrency;
  const accepted = status === "approuvee" || status === "remboursee";
  const vatEligible = accepted && tax.gt(0);
  const vatStatus = ((dash.vat?.status as VatRecoveryStatus | undefined) ?? "a_recuperer");
  const vatLate = vatEligible && vatIsLate(spent, vatStatus, today);
  const waiting = status === "soumise" && age > EXPENSE_WAIT_DAYS;
  const reimbursed = e.reimbursed_on ? isoDay(e.reimbursed_on) : null;

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const focus: Focus[] = [];
  if (canEdit && status === "soumise") {
    if (!dash.hasPerson) focus.push({ key: "who", kind: "action", title: t("expenseDash.f.who"), sub: t("expenseDash.f.whoSub"), href: "#note-entete", cta: t("expenseDash.cta.fill") });
    focus.push({ key: "approve", kind: waiting ? "po" : "action", title: t("expenseDash.f.approve", { amount: money(ttc.toNumber()) }),
      sub: t("expenseDash.f.approveSub", { days: age }), href: "#note-entete", cta: t("expenseDash.cta.decide") });
  }
  if (canEdit && !e.document_id && status !== "rejetee") focus.push({ key: "receipt", kind: "action", title: t("expenseDash.f.receipt"), sub: t("expenseDash.f.receiptSub"), href: "#note-justificatif", cta: t("expenseDash.cta.attach") });
  if (canEdit && status === "approuvee") focus.push({ key: "pay", kind: "po", title: t("expenseDash.f.reimburse", { amount: money(ttc.toNumber()) }), sub: t("expenseDash.f.reimburseSub"), href: "#note-entete", cta: t("expenseDash.cta.reimburse") });
  if (vatLate) focus.push({ key: "vat", kind: "vat", title: t("expenseDash.f.vat", { amount: money(tax.toNumber()) }), sub: t(`enums.vatRecovery.${vatStatus}`), href: "/finance?view=tva&source=note", cta: t("expenseDash.cta.declare") });
  if (foreign && !e.fx_date && status !== "rejetee") focus.push({ key: "fx", kind: "action", title: t("expenseDash.f.fx", { from: ccy, to: projectCurrency }), sub: t("expenseDash.f.fxSub"), href: "#note-entete", cta: t("expenseDash.cta.open") });

  const steps = [
    { key: "submitted", ok: true },
    { key: "person", ok: dash.hasPerson },
    { key: "receipt", ok: !!e.document_id },
    { key: "approved", ok: accepted },
    { key: "reimbursed", ok: status === "remboursee" },
    ...(tax.gt(0) ? [{ key: "vat", ok: vatEligible && (vatStatus === "recuperee" || vatStatus === "non_recuperable") }] : []),
  ];
  const okSteps = steps.filter((s) => s.ok).length;

  // Notes de la même personne sur 12 mois, dans la devise de cette note (pas d'addition entre devises)
  const hist = dash.history.filter((h) => h.currency === ccy);
  const otherCcy = [...new Set(dash.history.map((h) => String(h.currency)).filter((c) => c !== ccy))];
  const months = lastMonths(today, 12);
  const points = months.map((m) => {
    const v = hist.filter((h) => h.month === m).reduce((a, h) => a + Number(h.amount), 0);
    const label = fmt.dateTime(new Date(`${m}-15T12:00:00Z`), { month: "short", timeZone: "UTC" });
    return { key: m, label, value: v, title: `${fmt.dateTime(new Date(`${m}-15T12:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" })} : ${money(v)}` };
  });
  const total12 = hist.reduce((a, h) => a + Number(h.amount), 0);
  const n12 = hist.reduce((a, h) => a + Number(h.n), 0);
  const pending12 = hist.filter((h) => h.status === "soumise" || h.status === "approuvee").reduce((a, h) => a + Number(h.amount), 0);
  const byCat = Object.keys(CATEGORY_CLASS).map((c) => ({ key: c, value: hist.filter((h) => h.category === c).reduce((a, h) => a + Number(h.amount), 0) }));

  const payTone: Tone | null = status === "remboursee" ? "ok" : status === "rejetee" ? "neutral" : waiting ? "warn" : null;

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("expenseDash.amount")} value={money(ttc.toNumber())}
          sub={foreign && e.fx_date
            ? t("expenseDash.converted", { amount: money(ttc.mul(String(e.fx_rate)).toNumber(), projectCurrency), date: d(isoDay(e.fx_date)) })
            : t("expenseDash.amountSub", { ht: money(ttc.minus(tax).toNumber()), tax: money(tax.toNumber()) })} />
        <StatTile label={t("expenseDash.vat")} value={tax.gt(0) ? money(tax.toNumber()) : "—"} href={vatEligible ? "/finance?view=tva&source=note&status=all" : undefined}
          sub={!tax.gt(0) ? t("expenseDash.noVat") : vatEligible ? [t(`enums.vatRecovery.${vatStatus}`),
            dash.vat?.declared_period ? t("finance.vat.declaredIn", { period: String(dash.vat.declared_period) }) : null,
            dash.vat?.recovered_on ? d(String(dash.vat.recovered_on)) : null].filter(Boolean).join(" · ") : t("expenseDash.vatNotYet")}
          trend={vatLate ? { text: t("expenseDash.vatLate"), tone: "warn" } : vatEligible && vatStatus === "recuperee" ? { text: t("enums.vatRecovery.recuperee"), tone: "ok" } : null} />
        <StatTile label={t("expenseDash.reimbursement")} value={reimbursed ? d(reimbursed) : t(`enums.expenseStatus.${status}`)}
          sub={t("expenseDash.spent", { date: d(spent), days: age })}
          trend={payTone ? { text: status === "remboursee" ? t("expenseDash.reimbursedAfter", { days: daysBetween(spent, reimbursed ?? today) })
            : status === "rejetee" ? t("enums.expenseStatus.rejetee") : t("expenseDash.waiting", { days: age }), tone: payTone } : null} />
        <StatTile label={t("expenseDash.person12")} value={dash.hasPerson ? money(total12) : "—"}
          sub={dash.hasPerson ? `${t("expenseDash.person12Sub", { n: n12, pending: money(pending12) })}${otherCcy.length ? ` · ${t("vatDash.others", { list: otherCcy.join(", ") })}` : ""}` : t("expenseDash.noPerson")}>
          {dash.hasPerson && total12 > 0 ? <div className="mt-2"><MiniBars points={points} label={t("expenseDash.person12Chart", { currency: ccy })} /></div> : null}
        </StatTile>
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="note-a-faire" title={t("expenseDash.focus")} className="lg:col-span-3">
          {status === "rejetee" ? <p className="text-sm text-muted">{t("expenseDash.rejected")}</p> : focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("expenseDash.allClear")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
        </Panel>
        <Panel id="note-cycle" title={t("expenseDash.cycle", { ok: okSteps, total: steps.length })} className="lg:col-span-2">
          <ul className="mb-4 space-y-1.5 text-sm">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span aria-hidden className={s.ok ? "text-ok" : "text-muted"}>{s.ok ? "✓" : "○"}</span>
                <span>{t(`expenseDash.step.${s.key}`)}</span>
                <span className="sr-only">{s.ok ? t("invoiceDash.done") : t("invoiceDash.todo")}</span>
              </li>
            ))}
          </ul>
          {dash.hasPerson && total12 > 0 && <>
            <h3 className="mb-2 text-xs font-medium text-muted">{t("expenseDash.byCategory")}</h3>
            <Segments label={t("expenseDash.byCategoryChart", { currency: ccy })}
              parts={byCat.map((c) => ({ key: c.key, value: c.value, className: CATEGORY_CLASS[c.key]!, title: `${t(`enums.expenseCategory.${c.key}`)} : ${money(c.value)}` }))} />
            <Legend items={byCat.filter((c) => c.value > 0).map((c) => ({ label: `${t(`enums.expenseCategory.${c.key}`)} (${money(c.value)})`, className: CATEGORY_CLASS[c.key]! }))} />
          </>}
        </Panel>
      </div>
    </>
  );
}
