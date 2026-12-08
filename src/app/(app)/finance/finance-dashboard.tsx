import Link from "next/link";
import { getFormatter, getTimeZone, getTranslations } from "next-intl/server";
import { Chip, FocusItem, Legend, MiniBars, Panel, StatTile, type FocusKind } from "@/components/today/dashboard";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { VAT_RECOVERY_LATE_MONTHS } from "@/lib/domain/finance";
import { addDays, agingBucket, lastMonths, mainCurrency, monthBounds, trendPct } from "@/lib/domain/today";
import { cn } from "@/lib/utils";

/**
 * Finances › Tableau de bord (2026-12-08) : flux réels (paiements), pièces ouvertes (factures validées moins paiements et avoirs affectés),
 * banque et TVA. Aucun double comptage commande/facture/paiement ; jamais d'addition entre devises (devise principale + « autres devises »).
 */
export async function FinanceDashboard({ entity }: { entity: string | null }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const timeZone = await getTimeZone();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const mb = monthBounds(today);
  const months = lastMonths(today, 6);
  const in30 = addDays(today, 30);

  const data = await dbAsCurrentUser(async (tx) => {
    const entPay = entity ? tx`legal_entity_id = ${entity}` : tx`true`;
    // Factures : filtre entité par sous-requête (pas de jointure ligne × projet)
    const entInv = entity ? tx`project_id IN (SELECT id FROM projects WHERE legal_entity_id = ${entity})` : tx`true`;
    const [flows, open, bank, vatLate, closures] = await Promise.all([
      // Flux réels : paiements (encaissements / décaissements), 6 mois, par devise ; mois précédent jusqu'au même jour
      tx`SELECT to_char(paid_on, 'YYYY-MM') AS month, direction, currency, sum(amount)::text AS amount,
          coalesce(sum(amount) FILTER (WHERE paid_on <= ${mb.prevSameDay}::date), 0)::text AS to_same_day
        FROM payments WHERE paid_on >= ${mb.sixStart}::date AND paid_on <= ${today}::date AND ${entPay}
        GROUP BY 1, 2, 3`,
      // Pièces ouvertes : factures validées − paiements affectés − avoirs validés
      tx`WITH i AS MATERIALIZED (SELECT id, direction, number, currency, due_date, project_id, org_id, amount_ttc FROM invoices
            WHERE kind = 'facture' AND status = 'validee' AND ${entInv}
              AND (direction = 'fournisseur' AND (due_date IS NULL OR due_date <= ${in30}::date) OR direction = 'client' AND due_date < current_date))
        SELECT i.id, i.direction, i.number, i.currency, i.due_date::text AS due_date, i.project_id, o.name AS org,
          (current_date - i.due_date)::int AS days_late,
          (i.amount_ttc - coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)
            - coalesce((SELECT sum(amount_ttc) FROM invoices c WHERE c.credited_invoice_id = i.id AND c.status = 'validee'), 0))::text AS open
        FROM i JOIN organizations o ON o.id = i.org_id ORDER BY i.due_date NULLS LAST LIMIT 1000`,
      // Banque : solde par compte (ouverture + mouvements depuis la date d'ouverture) et mouvements non rapprochés
      tx`SELECT a.id, a.name, a.currency,
          (a.opening_balance + coalesce((SELECT sum(amount) FROM bank_transactions WHERE bank_account_id = a.id AND booked_on >= a.opening_date), 0))::text AS balance,
          (SELECT count(*)::int FROM bank_transactions WHERE bank_account_id = a.id AND payment_id IS NULL AND payroll_payment_id IS NULL) AS pending
        FROM bank_accounts a WHERE a.archived_at IS NULL AND ${entPay} ORDER BY a.name`,
      tx`SELECT i.currency, sum(i.tax_amount)::text AS amount, count(*)::int AS n
        FROM invoices i LEFT JOIN vat_recoveries v ON v.invoice_id = i.id
        WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status = 'validee' AND i.tax_amount > 0 AND ${entInv}
          AND coalesce(v.status, 'a_recuperer') IN ('a_recuperer','declaree')
          AND (i.issue_date + make_interval(months => ${VAT_RECOVERY_LATE_MONTHS}))::date < current_date
        GROUP BY i.currency ORDER BY i.currency`,
      // Clôture du mois précédent : entités ayant eu des paiements ce mois-là sans clôture enregistrée
      tx`SELECT le.id, le.code FROM legal_entities le
        WHERE ${entity ? tx`le.id = ${entity}` : tx`true`}
          AND EXISTS (SELECT 1 FROM payments p WHERE p.legal_entity_id = le.id AND p.paid_on >= ${mb.prevStart}::date AND p.paid_on < ${mb.monthStart}::date)
          AND NOT EXISTS (SELECT 1 FROM period_closures c WHERE c.legal_entity_id = le.id AND c.month = ${mb.prevStart}::date)
        ORDER BY le.code`,
    ]);
    return { flows, open: open.filter((x) => Number(x.open) > 0), bank, vatLate, closures };
  });

  const money = (v: number, c: string) => fmt.number(v, { style: "currency", currency: c, maximumFractionDigits: 0 });
  const compact = (v: number, c: string) => fmt.number(v, { style: "currency", currency: c, notation: "compact", maximumFractionDigits: 1 });
  const monthName = (ym: string, style: "long" | "short") => fmt.dateTime(new Date(`${ym}-15T12:00:00Z`), { month: style, timeZone: "UTC" });
  const withEntity = (href: string) => (entity ? `${href}${href.includes("?") ? "&" : "?"}entity=${entity}` : href);
  const others = (list: string[]) => (list.length ? t("today.dash.otherCurrencies", { list: list.join(", ") }) : undefined);

  // Flux
  const flows = data.flows.map((f) => ({ month: String(f.month), dir: String(f.direction), currency: String(f.currency), amount: Number(f.amount), toSameDay: Number(f.to_same_day) }));
  const cur = months[months.length - 1]!, prev = months[months.length - 2]!;
  const flowMain = mainCurrency(flows.map((f) => ({ currency: f.currency, amount: f.amount })));
  const ccy = flowMain.currency;
  const sumFlow = (dir: string, m: string) => flows.filter((f) => f.dir === dir && f.month === m && f.currency === ccy).reduce((s, f) => s + f.amount, 0);
  const sumPrevToDate = (dir: string) => flows.filter((f) => f.dir === dir && f.month === prev && f.currency === ccy).reduce((s, f) => s + f.toSameDay, 0);
  const inNow = sumFlow("encaissement", cur), outNow = sumFlow("decaissement", cur);
  const inTrend = trendPct(inNow, sumPrevToDate("encaissement")), outTrend = trendPct(outNow, sumPrevToDate("decaissement"));

  // Créances échues et fournisseurs à payer
  const open = data.open.map((x) => ({ id: String(x.id), dir: String(x.direction), number: String(x.number), currency: String(x.currency), due: x.due_date ? String(x.due_date) : null,
    project: String(x.project_id), org: String(x.org), daysLate: Number(x.days_late ?? 0), open: Number(x.open) }));
  const recv = open.filter((x) => x.dir === "client");
  const pay = open.filter((x) => x.dir === "fournisseur");
  const recvMain = mainCurrency(recv.map((x) => ({ currency: x.currency, amount: x.open })));
  const payMain = mainCurrency(pay.map((x) => ({ currency: x.currency, amount: x.open })));
  const recvTotal = recv.filter((x) => x.currency === recvMain.currency).reduce((s, x) => s + x.open, 0);
  const payTotal = pay.filter((x) => x.currency === payMain.currency).reduce((s, x) => s + x.open, 0);
  const payLate = pay.filter((x) => x.due !== null && x.due < today);
  const buckets = [0, 1, 2, 3].map((b) => {
    const rows = recv.filter((x) => x.currency === recvMain.currency && agingBucket(x.daysLate) === b);
    return { b, n: rows.length, amount: rows.reduce((s, x) => s + x.open, 0) };
  });
  const agingMax = Math.max(...buckets.map((b) => b.amount), 0);

  // Banque
  const bank = data.bank.map((a) => ({ id: String(a.id), name: String(a.name), currency: String(a.currency), balance: Number(a.balance), pending: Number(a.pending) }));
  const bankMain = mainCurrency(bank.map((a) => ({ currency: a.currency, amount: Math.abs(a.balance) }))).currency ?? bank[0]?.currency ?? null;
  const bankBalance = bank.filter((a) => a.currency === bankMain).reduce((s, a) => s + a.balance, 0);
  const bankOthers = [...new Set(bank.filter((a) => a.currency !== bankMain).map((a) => a.currency))];
  const pending = bank.reduce((s, a) => s + a.pending, 0);
  const pendingAccount = bank.find((a) => a.pending > 0);

  // À faire maintenant (≤ 5), classé par impact
  type Focus = { key: string; kind: FocusKind; title: string; sub?: string; href: string; cta: string };
  const oldest = [...recv].sort((a, b) => b.daysLate - a.daysLate)[0];
  const latePay = [...payLate].sort((a, b) => (a.due ?? "").localeCompare(b.due ?? ""))[0];
  const focus: Focus[] = [
    ...(oldest ? [{ key: "recv", kind: "receivable" as const, title: `${oldest.number} · ${oldest.org}`, href: withEntity("/finance?view=creances"), cta: t("today.dash.cta.remind"),
      sub: `${money(oldest.open, oldest.currency)} · ${t("finance.receivables.daysLate", { n: oldest.daysLate })}` }] : []),
    ...(latePay ? [{ key: "pay", kind: "po" as const, title: `${latePay.number} · ${latePay.org}`, href: withEntity("/finance?view=fournisseurs"), cta: t("financeDash.cta.pay"),
      sub: `${money(latePay.open, latePay.currency)} · ${t("financeDash.payLateSub", { n: payLate.length })}` }] : []),
    ...(pendingAccount ? [{ key: "bank", kind: "intervention" as const, title: t("financeDash.reconcileTitle", { n: pending }), href: `/finance?view=banque&account=${pendingAccount.id}`,
      cta: t("financeDash.cta.reconcile"), sub: bank.filter((a) => a.pending > 0).map((a) => `${a.name} (${a.pending})`).join(" · ") }] : []),
    ...data.vatLate.map((v) => ({ key: `vat-${v.currency}`, kind: "vat" as const, title: t("finance.vat.lateLine", { count: Number(v.n) }), href: withEntity("/finance?view=tva"),
      cta: t("common.open"), sub: money(Number(v.amount), String(v.currency)) })),
    ...(data.closures.length ? [{ key: "close", kind: "gonogo" as const, title: t("financeDash.closeTitle", { month: monthName(prev, "long") }), href: "/finance?view=clotures",
      cta: t("financeDash.cta.close"), sub: data.closures.map((c) => String(c.code)).join(" · ") }] : []),
  ].slice(0, 5);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("today.dash.cashIn", { month: monthName(cur, "long") })} href={withEntity("/finance?view=paiements")}
          value={ccy ? compact(inNow, ccy) : "—"} sub={ccy ? others(flowMain.others) : t("today.dash.noCash")}
          trend={inTrend === null ? null : { text: t("today.dash.vsLastMonth", { pct: inTrend > 0 ? `+${inTrend}` : String(inTrend) }), tone: inTrend >= 0 ? "ok" : "danger" }}>
          {ccy && <MiniBars label={t("today.dash.cashChart", { currency: ccy })}
            points={months.map((m) => ({ key: m, label: monthName(m, "short"), value: sumFlow("encaissement", m), title: `${monthName(m, "long")} : ${money(sumFlow("encaissement", m), ccy)}` }))} />}
        </StatTile>
        <StatTile label={t("financeDash.cashOut", { month: monthName(cur, "long") })} href={withEntity("/finance?view=paiements")}
          value={ccy ? compact(outNow, ccy) : "—"} sub={ccy ? t("financeDash.cashOutSub") : t("financeDash.noFlows")}
          trend={outTrend === null ? null : { text: t("today.dash.vsLastMonth", { pct: outTrend > 0 ? `+${outTrend}` : String(outTrend) }), tone: "neutral" }} />
        <StatTile label={t("today.dash.receivables")} href={withEntity("/finance?view=creances")}
          value={recvMain.currency ? compact(recvTotal, recvMain.currency) : "—"}
          sub={recvMain.currency ? [t("today.dash.receivablesSub", { n: recv.length }), others(recvMain.others)].filter(Boolean).join(" · ") : t("today.kpi.receivablesNone")} />
        <StatTile label={t("financeDash.toPay")} href={withEntity("/finance?view=fournisseurs")}
          value={payMain.currency ? compact(payTotal, payMain.currency) : "—"}
          sub={payMain.currency ? [t("financeDash.toPaySub", { n: pay.length, late: payLate.length }), others(payMain.others)].filter(Boolean).join(" · ") : t("financeDash.toPayNone")} />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel id="a-faire" title={t("financeDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("financeDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {recv.length > 0 && <Chip href={withEntity("/finance?view=creances")} label={t("finance.views.creances")} count={recv.length} tone="danger" />}
            {payLate.length > 0 && <Chip href={withEntity("/finance?view=fournisseurs")} label={t("financeDash.payLateChip")} count={payLate.length} tone="warn" />}
            {pending > 0 && <Chip href="/finance?view=banque" label={t("financeDash.pendingChip")} count={pending} tone="accent" />}
          </div>
        </Panel>

        <Panel id="banque" title={t("financeDash.bank")} className="lg:col-span-2" link={{ href: "/finance?view=banque", label: t("common.seeAll") }}>
          {bank.length === 0 || !bankMain ? <p className="text-sm text-muted">{t("financeDash.bankNone")}</p> : <>
            <p className="text-3xl font-bold tabular-nums text-fg">{compact(bankBalance, bankMain)}</p>
            <p className="mb-3 text-sm text-muted">{[t("financeDash.bankSub", { n: bank.length }), others(bankOthers)].filter(Boolean).join(" · ")}</p>
            <ul className="divide-y divide-border text-sm">
              {bank.slice(0, 6).map((a) => (
                <li key={a.id} className="flex items-center gap-2 py-1.5">
                  <Link href={`/finance?view=banque&account=${a.id}`} className="min-w-0 truncate text-fg hover:underline">{a.name}</Link>
                  {a.pending > 0 && <span className="shrink-0 rounded-full bg-accent/10 px-1.5 text-xs font-semibold text-accent">{t("financeDash.pendingShort", { n: a.pending })}</span>}
                  <span className={cn("ml-auto shrink-0 tabular-nums", a.balance < 0 ? "text-danger" : "text-fg")}>{money(a.balance, a.currency)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted">{t("financeDash.bankNote")}</p>
          </>}
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel id="flux" title={t("financeDash.flows")} className="lg:col-span-3" link={{ href: withEntity("/finance?view=tresorerie"), label: t("financeDash.treasuryLink") }}>
          {!ccy ? <p className="text-sm text-muted">{t("financeDash.noFlows")}</p> : <FlowsChart ccy={ccy} months={months.map((m) => ({
            key: m, label: monthName(m, "short"), long: monthName(m, "long"), inflow: sumFlow("encaissement", m), outflow: sumFlow("decaissement", m) }))}
            labels={{ chart: t("financeDash.flowsChart", { currency: ccy }), inflow: t("financeDash.inflow"), outflow: t("financeDash.outflow") }}
            fmt={(v) => compact(v, ccy)} full={(v) => money(v, ccy)} />}
          {ccy && flowMain.others.length > 0 && <p className="mt-2 text-xs text-muted">{others(flowMain.others)}</p>}
        </Panel>

        <Panel id="anciennete" title={t("financeDash.aging")} className="lg:col-span-2" link={{ href: withEntity("/finance?view=creances"), label: t("common.seeAll") }}>
          {!recvMain.currency ? <p className="text-sm text-muted">{t("today.kpi.receivablesNone")}</p> : (
            <ul className="space-y-2" aria-label={t("today.dash.receivablesChart", { currency: recvMain.currency })}>
              {buckets.map((b) => (
                <li key={b.b} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-2 text-sm" title={`${t(`today.dash.aging.${b.b}`)} : ${money(b.amount, recvMain.currency!)} (${b.n})`}>
                  <span className="text-muted">{t(`today.dash.aging.${b.b}`)}</span>
                  <span className="h-3 rounded-r bg-surface-2">
                    {b.amount > 0 && <span className={cn("block h-3 rounded-r", AGING_RAMP[b.b])} style={{ width: `${Math.max(3, (b.amount / agingMax) * 100)}%` }} />}
                  </span>
                  <span className="tabular-nums text-fg">{b.amount > 0 ? `${compact(b.amount, recvMain.currency!)} (${b.n})` : "—"}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

const AGING_RAMP = ["bg-danger/40", "bg-danger/60", "bg-danger/80", "bg-danger"];

/** Encaissements vs décaissements, 6 mois : barres groupées sur un seul axe, légende, libellé du mois courant, infobulle par barre. */
function FlowsChart({ ccy, months, labels, fmt, full }: {
  ccy: string; months: { key: string; label: string; long: string; inflow: number; outflow: number }[];
  labels: { chart: string; inflow: string; outflow: string }; fmt: (v: number) => string; full: (v: number) => string;
}) {
  const max = Math.max(...months.flatMap((m) => [m.inflow, m.outflow]), 0);
  const h = (v: number) => (max > 0 && v > 0 ? `${Math.max(4, (v / max) * 100)}%` : "2px");
  const last = months[months.length - 1];
  return (
    <div data-currency={ccy}>
      <div role="img" aria-label={labels.chart} className="flex h-36 items-end gap-3 border-b border-border">
        {months.map((m) => (
          <div key={m.key} className="flex h-full flex-1 items-end justify-center gap-0.5">
            <div title={`${m.long} · ${labels.inflow} : ${full(m.inflow)}`} className="w-1/3 max-w-6 rounded-t bg-accent" style={{ height: h(m.inflow) }} />
            <div title={`${m.long} · ${labels.outflow} : ${full(m.outflow)}`} className="w-1/3 max-w-6 rounded-t bg-primary/70" style={{ height: h(m.outflow) }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-3 text-xs text-muted">{months.map((m) => <span key={m.key} className="flex-1 text-center">{m.label}</span>)}</div>
      {last && <p className="mt-2 text-sm text-fg">
        <span className="font-semibold">{last.long}</span> · {labels.inflow} <span className="font-semibold tabular-nums">{fmt(last.inflow)}</span> · {labels.outflow} <span className="font-semibold tabular-nums">{fmt(last.outflow)}</span>
      </p>}
      <Legend items={[{ label: labels.inflow, className: "bg-accent" }, { label: labels.outflow, className: "bg-primary/70" }]} />
    </div>
  );
}
