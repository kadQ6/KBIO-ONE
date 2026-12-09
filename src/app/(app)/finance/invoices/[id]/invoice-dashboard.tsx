import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { CopyText } from "@/components/finance/finance-client";
import { FocusItem, Legend, Panel, Ring, Segments, StatTile, type FocusKind, type Tone } from "@/components/today/dashboard";
import type { Tx } from "@/lib/db";
import { dunningDraft, invoiceOpen, vatIsLate, type VatRecoveryStatus } from "@/lib/domain/finance";
import { D } from "@/lib/domain/money";
import { daysBetween } from "@/lib/domain/today";
import { isoDay } from "@/lib/utils";

type R = Record<string, unknown>;

/** Règlement, avoirs et suivi de TVA d'une facture, lus sous RLS. */
export async function loadInvoiceDashboard(tx: Tx, id: string) {
  const payments = await tx`SELECT a.id, a.amount::text AS amount, p.paid_on::text AS paid_on, p.method, p.reference
    FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.invoice_id = ${id} ORDER BY p.paid_on DESC`;
  const credits = await tx`SELECT id, number, status, amount_ttc::text AS amount_ttc FROM invoices WHERE credited_invoice_id = ${id} ORDER BY issue_date DESC`;
  const [vat] = await tx`SELECT status FROM vat_recoveries WHERE invoice_id = ${id}`;
  const [proj] = await tx`SELECT p.currency FROM projects p JOIN invoices i ON i.project_id = p.id WHERE i.id = ${id}`;
  return { payments: payments as R[], credits: credits as R[], vatStatus: (vat?.status as VatRecoveryStatus | undefined) ?? null, projectCurrency: String(proj?.currency ?? "") };
}

/**
 * Fiche facture — tableau de bord (2026-12-09) : montant TTC (contre-valeur projet au taux daté), réglé (paiements affectés), reste dû
 * (TTC − paiements − avoirs validés, comme les créances), échéance ; « À faire maintenant » = validation du brouillon, écarts avec la commande,
 * relance (brouillon de texte à copier, aucun envoi) ou paiement en retard, échéance proche, TVA à récupérer, taux non daté ;
 * cycle de la facture et répartition réglé / avoirs / reste dû. Données réelles (RLS) uniquement.
 */
export async function InvoiceDashboard({ inv, lineCount, issues, dash, today }: {
  inv: R; lineCount: number; issues: number; dash: Awaited<ReturnType<typeof loadInvoiceDashboard>>; today: string;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const lang = (await getLocale()) === "en" ? "en" : "fr";
  const ccy = String(inv.currency);
  const client = inv.direction === "client";
  const status = String(inv.status);
  const validated = status === "validee";
  const isCredit = inv.kind === "avoir";
  const money = (v: number, c = ccy) => fmt.number(v, { style: "currency", currency: c });
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const when = (iso: string) => {
    const diff = daysBetween(today, iso);
    return diff < 0 ? t("invoiceDash.lateBy", { days: -diff }) : diff === 0 ? t("common.today") : t("common.inDays", { days: diff });
  };

  const ttc = D(String(inv.amount_ttc));
  const allocated = dash.payments.reduce((a, p) => a.plus(String(p.amount)), D(0));
  const credited = dash.credits.filter((c) => c.status === "validee").reduce((a, c) => a.plus(String(c.amount_ttc)), D(0));
  const open = invoiceOpen({ id: String(inv.id), direction: client ? "client" : "fournisseur", kind: isCredit ? "avoir" : "facture", status, po_id: (inv.po_id as string | null) ?? null,
    amount_ht: String(inv.amount_ht), amount_ttc: ttc.toString(), fx_rate: String(inv.fx_rate), due_date: inv.due_date ? isoDay(inv.due_date) : null, allocated: allocated.toString(), credited: credited.toString() });
  const due = inv.due_date ? isoDay(inv.due_date) : null;
  const dueDiff = due ? daysBetween(today, due) : null;
  const late = validated && !isCredit && open.gt(0) && dueDiff !== null && dueDiff < 0;
  const soon = validated && !isCredit && open.gt(0) && dueDiff !== null && dueDiff >= 0 && dueDiff <= 7;
  const foreign = dash.projectCurrency && ccy !== dash.projectCurrency;
  const lastPay = dash.payments[0] ? isoDay(dash.payments[0].paid_on) : null;
  const tax = Number(inv.tax_amount);
  const vatTracked = !client && validated && !isCredit && tax > 0;
  const vatStatus: VatRecoveryStatus = dash.vatStatus ?? "a_recuperer";
  const vatLate = vatTracked && vatIsLate(isoDay(inv.issue_date), vatStatus, today);
  const ttcN = ttc.toNumber();
  const pct = (v: number) => (ttcN > 0 ? Math.round((v / ttcN) * 100) : 0);
  const finance = `/projects/${inv.project_id}?tab=finances`;

  type Step = { key: string; ok: boolean };
  const steps: Step[] = [
    { key: "lines", ok: lineCount > 0 },
    ...(inv.po_id && !client ? [{ key: "matched", ok: lineCount > 0 && issues === 0 }] : []),
    { key: "validated", ok: validated },
    { key: "due", ok: !!due },
    ...(!isCredit ? [{ key: "settled", ok: validated && open.isZero() }] : []),
    ...(vatTracked ? [{ key: "vat", ok: vatStatus === "recuperee" || vatStatus === "non_recuperable" }] : []),
  ];
  const okSteps = steps.filter((s) => s.ok).length;

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string; control?: React.ReactNode };
  const focus: Focus[] = [];
  if (status === "brouillon") {
    if (issues > 0) focus.push({ key: "issues", kind: "risk", title: t("invoiceDash.f.issues", { n: issues }), sub: t("invoiceDash.f.issuesSub"), href: "#facture-lignes", cta: t("invoiceDash.cta.check") });
    if (!due && !isCredit) focus.push({ key: "due", kind: "action", title: t("invoiceDash.f.due"), sub: t("invoiceDash.f.dueSub"), href: "#facture-entete", cta: t("invoiceDash.cta.fill") });
    focus.push({ key: "validate", kind: "action", title: t("invoiceDash.f.validate"), sub: t("invoiceDash.f.validateSub"), href: "#facture-entete", cta: t("invoiceDash.cta.validate") });
  }
  if (late && due) {
    focus.push(client
      ? { key: "dunning", kind: "receivable", title: t("invoiceDash.f.dunning", { amount: money(open.toNumber()) }), sub: when(due), href: "/finance?view=creances", cta: t("invoiceDash.cta.receivables"),
        control: <CopyText label={t("finance.invoices.dunning")} text={dunningDraft({ number: String(inv.number), issue_date: d(isoDay(inv.issue_date)), due_date: d(due),
          open: fmt.number(open.toNumber(), { minimumFractionDigits: 2 }), currency: ccy }, String(inv.org_name), lang)} /> }
      : { key: "pay", kind: "po", title: t("invoiceDash.f.pay", { amount: money(open.toNumber()) }), sub: when(due), href: finance, cta: t("invoiceDash.cta.pay") });
  }
  if (soon && due) focus.push({ key: "soon", kind: client ? "receivable" : "po", title: t(client ? "invoiceDash.f.soonClient" : "invoiceDash.f.soonSupplier", { amount: money(open.toNumber()) }), sub: when(due), href: finance, cta: t("invoiceDash.cta.open") });
  if (vatLate) focus.push({ key: "vat", kind: "vat", title: t("invoiceDash.f.vat", { amount: money(tax) }), sub: t(`enums.vatRecovery.${vatStatus}`), href: "/finance?view=tva", cta: t("invoiceDash.cta.open") });
  if (foreign && !inv.fx_date && status !== "annulee") focus.push({ key: "fx", kind: "action", title: t("invoiceDash.f.fx", { from: ccy, to: dash.projectCurrency }), sub: t("invoiceDash.f.fxSub"), href: "#facture-entete", cta: t("invoiceDash.cta.open") });

  const openTone: Tone | null = late ? "danger" : soon ? "warn" : validated && !isCredit && open.isZero() ? "ok" : null;
  const parts = [
    { key: "paid", value: allocated.toNumber(), className: "bg-ok", label: t(client ? "invoiceDash.collected" : "invoiceDash.paid") },
    { key: "credited", value: credited.toNumber(), className: "bg-accent/60", label: t("invoiceDash.credited") },
    { key: "open", value: open.toNumber(), className: late ? "bg-danger" : "bg-muted/40", label: t("invoiceDash.open") },
  ];

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("invoiceDash.amount")} value={money(ttcN)}
          sub={foreign && inv.fx_date
            ? t("invoiceDash.converted", { amount: money(ttc.mul(String(inv.fx_rate)).toNumber(), dash.projectCurrency), date: d(isoDay(inv.fx_date)) })
            : t("invoiceDash.amountSub", { ht: money(Number(inv.amount_ht)), tax: money(tax) })} />
        <StatTile label={t(client ? "invoiceDash.collected" : "invoiceDash.paid")} value={isCredit ? "—" : money(allocated.toNumber())}
          sub={dash.payments.length ? t("invoiceDash.paymentsSub", { n: dash.payments.length, date: d(lastPay!) }) : t("invoiceDash.noPayment")}>
          {!isCredit && validated && ttcN > 0 ? <Ring value={Math.min(allocated.plus(credited).toNumber(), ttcN)} max={ttcN} label={t("invoiceDash.settledRing", { pct: pct(allocated.plus(credited).toNumber()) })} /> : null}
        </StatTile>
        <StatTile label={t("invoiceDash.openTile")} value={isCredit || !validated ? "—" : money(open.toNumber())}
          sub={isCredit ? t("invoiceDash.isCredit") : !validated ? t("invoiceDash.notValidated") : credited.gt(0) ? t("invoiceDash.creditedSub", { amount: money(credited.toNumber()) }) : t("invoiceDash.noCredit")}
          trend={openTone ? { text: openTone === "ok" ? t("invoiceDash.settled") : when(due!), tone: openTone } : null} />
        <StatTile label={t("invoiceDash.dueTile")} value={due ? d(due) : "—"}
          sub={t("invoiceDash.issued", { date: d(isoDay(inv.issue_date)) })}
          trend={vatTracked ? { text: t("invoiceDash.vatBadge", { status: t(`enums.vatRecovery.${vatStatus}`) }), tone: vatLate ? "warn" : vatStatus === "recuperee" ? "ok" : "neutral" } : null} />
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="facture-a-faire" title={t("invoiceDash.focus")} className="lg:col-span-3">
          {status === "annulee" ? <p className="text-sm text-muted">{t("invoiceDash.cancelled")}</p> : focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("invoiceDash.allClear")}</p></div>
          ) : (
            <ol className="space-y-2">
              {focus.slice(0, 5).map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} control={f.control} />)}
            </ol>
          )}
        </Panel>
        <Panel id="facture-cycle" title={t("invoiceDash.cycle", { ok: okSteps, total: steps.length })} className="lg:col-span-2">
          <ul className="mb-4 space-y-1.5 text-sm">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span aria-hidden className={s.ok ? "text-ok" : "text-muted"}>{s.ok ? "✓" : "○"}</span>
                <span>{t(`invoiceDash.step.${s.key}`)}</span>
                <span className="sr-only">{s.ok ? t("invoiceDash.done") : t("invoiceDash.todo")}</span>
              </li>
            ))}
          </ul>
          {!isCredit && validated && ttcN > 0 && <>
            <h3 className="mb-2 text-xs font-medium text-muted">{t("invoiceDash.settlement")}</h3>
            <Segments label={t("invoiceDash.settlementChart")} parts={parts.map((p) => ({ key: p.key, value: p.value, className: p.className, title: `${p.label} : ${money(p.value)}` }))} />
            <Legend items={parts.filter((p) => p.value > 0).map((p) => ({ label: `${p.label} (${money(p.value)})`, className: p.className }))} />
          </>}
          {dash.payments.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs">
              {dash.payments.slice(0, 5).map((p) => (
                <li key={String(p.id)} className="flex justify-between gap-2"><span>{d(isoDay(p.paid_on))}{p.method ? ` · ${t(`enums.paymentMethod.${p.method}`)}` : ""}{p.reference ? ` · ${p.reference}` : ""}</span>
                  <span className="whitespace-nowrap font-medium">{money(Number(p.amount))}</span></li>
              ))}
            </ul>
          )}
          {dash.credits.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs">
              {dash.credits.map((c) => (
                <li key={String(c.id)} className="flex justify-between gap-2"><a href={`/finance/invoices/${c.id}`} className="text-accent hover:underline">{t("invoiceDash.creditNote", { number: String(c.number) })}</a>
                  <span className="whitespace-nowrap">{money(Number(c.amount_ttc))}{c.status !== "validee" ? ` · ${t(`enums.invoiceStatus.${c.status}`)}` : ""}</span></li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
