import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Panel, StatTile } from "@/components/today/dashboard";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { AGING_BUCKETS, HORIZONS, cashForecast, financingNeed, hrForecast, offBudget, receivablesAging, receivablesConcentration, type ForecastFlow } from "@/lib/domain/forecast";
import { loadFinance } from "@/lib/queries/finance";
import { currencyRef } from "@/lib/queries/currency-ref";
import { mainCurrency } from "@/lib/domain/today";
import { serverToday } from "@/lib/time/server";
import { cn } from "@/lib/utils";

/** Projets pris en compte (au-delà : signalé, jamais tronqué en silence). */
const MAX_PROJECTS = 2000;

/**
 * Finances › Prévisionnel (2026-12-11) : trésorerie 30/60/90 j, besoin de financement par projet, créances par ancienneté et par client,
 * marge finale estimée, coûts RH à venir, engagements hors budget. Pilotage de gestion uniquement (pas de comptabilité réglementaire).
 */
export async function ForecastView({ entity, showHr }: { entity: string | null; showHr: boolean }) {
  const ccyRef = await currencyRef(entity);
  const t = await getTranslations("forecast");
  const tf = await getTranslations();
  const fmt = await getFormatter();
  const today = await serverToday();

  const data = await dbAsCurrentUser(async (tx) => {
    const entPay = entity ? tx`legal_entity_id = ${entity}` : tx`true`;
    const entProj = entity ? tx`p.legal_entity_id = ${entity}` : tx`true`;
    const [bank, open, expenses, payroll, pos, projects, cats] = await Promise.all([
      tx`SELECT a.currency, (a.opening_balance + coalesce((SELECT sum(amount) FROM bank_transactions WHERE bank_account_id = a.id AND booked_on >= a.opening_date), 0))::text AS balance
        FROM bank_accounts a WHERE a.archived_at IS NULL AND ${entPay}`,
      // Pièces validées ouvertes (TTC − paiements affectés − avoirs validés)
      tx`SELECT i.direction, i.currency, i.due_date::text AS due, i.org_id, o.name AS org,
          (i.amount_ttc - coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)
            - coalesce((SELECT sum(amount_ttc) FROM invoices c WHERE c.credited_invoice_id = i.id AND c.status = 'validee'), 0))::text AS open
        FROM invoices i JOIN projects p ON p.id = i.project_id JOIN organizations o ON o.id = i.org_id
        WHERE i.kind = 'facture' AND i.status = 'validee' AND ${entProj}`,
      // Notes approuvées non remboursées : à rembourser maintenant
      tx`SELECT e.currency, sum(e.amount_ttc)::text AS amount FROM expenses e JOIN projects p ON p.id = e.project_id
        WHERE e.status = 'approuvee' AND ${entProj} GROUP BY e.currency`,
      // Paie : reste à verser (RLS : rôles habilités seulement)
      showHr ? tx`SELECT r.currency, coalesce(r.due_date, (r.period + interval '1 month - 1 day')::date)::text AS due,
          (r.amount - coalesce((SELECT sum(amount) FROM payroll_payments WHERE run_id = r.id), 0))::text AS rest
        FROM payroll_runs r WHERE ${entPay}` : Promise.resolve([]),
      // Commandes engagées : reste à facturer TTC (décaissement à venir, devise commande), sans échéance connue
      tx`SELECT po.currency, (sum(l.quantity * l.unit_price * (1 + coalesce(l.tax_pct, 0) / 100)) - coalesce((SELECT sum(CASE WHEN i.kind = 'avoir' THEN -i.amount_ttc ELSE i.amount_ttc END)
            FROM invoices i WHERE i.po_id = po.id AND i.status = 'validee'), 0))::text AS rest
        FROM purchase_orders po JOIN po_lines l ON l.po_id = po.id JOIN projects p ON p.id = po.project_id
        WHERE po.status NOT IN ('demande','annulee') AND ${entProj} GROUP BY po.id`,
      tx`SELECT p.id, p.code, p.title, p.currency FROM projects p WHERE p.archived_at IS NULL AND p.status NOT IN ('annule') AND ${entProj}
        ORDER BY p.code LIMIT ${MAX_PROJECTS + 1}`,
      // Engagé par projet × catégorie (devise projet) face au dernier budget validé
      tx`WITH b AS (SELECT DISTINCT ON (project_id) id, project_id FROM budgets WHERE status = 'valide' ORDER BY project_id, revision_no DESC),
        c AS (SELECT po.project_id, po.budget_category AS category, sum(l.quantity * l.unit_price * po.fx_rate) AS committed
          FROM purchase_orders po JOIN po_lines l ON l.po_id = po.id JOIN projects p ON p.id = po.project_id
          WHERE po.status NOT IN ('demande','annulee') AND ${entProj} GROUP BY 1, 2)
        SELECT c.project_id, c.category, c.committed::numeric(18,2)::text AS committed, (b.id IS NOT NULL) AS has_budget,
          (SELECT sum(amount)::text FROM budget_lines bl WHERE bl.budget_id = b.id AND bl.category IS NOT DISTINCT FROM c.category) AS budget
        FROM c LEFT JOIN b ON b.project_id = c.project_id`,
    ]);
    const truncated = projects.length > MAX_PROJECTS;
    const list = projects.slice(0, MAX_PROJECTS);
    const fin = await loadFinance(tx, list.map((p) => String(p.id)));
    return { bank, open, expenses, payroll, pos, projects: list, truncated, fin, cats };
  });

  const money = (v: unknown, c: string) => fmt.number(Number(v), { style: "currency", currency: c, maximumFractionDigits: 0 });
  const pct = (v: number) => fmt.number(v, { style: "percent", maximumFractionDigits: 0 });
  const withEntity = (href: string) => (entity ? `${href}${href.includes("?") ? "&" : "?"}entity=${entity}` : href);
  const day = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const plusDays = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  // 1. Trésorerie prévisionnelle
  const openItems = data.open.map((x) => ({ dir: String(x.direction), currency: String(x.currency), due: x.due ? String(x.due) : null, orgId: String(x.org_id), org: String(x.org), open: Number(x.open) }))
    .filter((x) => x.open > 0);
  const flows: ForecastFlow[] = [
    // Facture fournisseur sans échéance : exigible → aujourd'hui ; créance client sans échéance : non datée
    ...openItems.map((x) => ({ kind: x.dir === "client" ? "client" as const : "fournisseur" as const, currency: x.currency, amount: x.dir === "client" ? x.open : -x.open,
      due: x.due ?? (x.dir === "client" ? null : today) })),
    ...data.expenses.map((e) => ({ kind: "frais" as const, currency: String(e.currency), amount: -Number(e.amount), due: today })),
    ...data.payroll.filter((r) => Number(r.rest) > 0).map((r) => ({ kind: "paie" as const, currency: String(r.currency), amount: -Number(r.rest), due: String(r.due) })),
    ...data.pos.filter((p) => Number(p.rest) > 0).map((p) => ({ kind: "fournisseur" as const, currency: String(p.currency), amount: -Number(p.rest), due: null })),
  ];
  const cash = cashForecast(today, data.bank.map((b) => ({ currency: String(b.currency), amount: String(b.balance) })), flows);
  // Devise principale : référence de l'entité ou montants convertis, jamais des montants bruts de devises différentes
  const mainCcy = mainCurrency(cash.map((c) => ({ currency: c.currency, amount: c.opening.abs().plus(c.inflows[30].abs()).plus(c.outflows[30].abs()).toNumber() || 1 })), ccyRef).currency;
  const main = cash.find((c) => c.currency === mainCcy) ?? cash[0];

  // 2. Besoin de financement et 4. marge finale, par projet (devise projet)
  const projRows = data.projects.map((p) => {
    const f = data.fin.get(String(p.id));
    if (!f) return null;
    const ccy = String(p.currency);
    return { id: String(p.id), code: String(p.code), title: String(p.title), ccy, f, need: financingNeed(f, ccy) };
  }).filter((x): x is NonNullable<typeof x> => x !== null);
  const needs = projRows.filter((r) => r.need.need.gt(0)).sort((a, b) => b.need.need.cmp(a.need.need));
  const margins = projRows.filter((r) => r.f.margin !== null).sort((a, b) => (a.f.marginRate?.toNumber() ?? 0) - (b.f.marginRate?.toNumber() ?? 0));
  const negative = margins.filter((r) => r.f.margin!.isNegative()).length;
  const code = new Map(projRows.map((r) => [r.id, r]));

  // 3. Créances : ancienneté (toutes devises) et concentration (devise principale)
  const recv = openItems.filter((x) => x.dir === "client");
  const aging = receivablesAging(today, recv);
  const recvCcy = mainCurrency(aging.map((a) => ({ currency: a.currency, amount: a.total.toNumber() })), ccyRef).currency;
  const conc = recvCcy ? receivablesConcentration(recv.filter((x) => x.currency === recvCcy)) : null;

  // 5. RH à venir (rôles habilités)
  const hr = showHr ? hrForecast(today, projRows.filter((r) => r.f.hrDetail).map((r) => ({ currency: r.ccy, byMonth: r.f.hrDetail!.byMonth }))) : null;
  const monthLabel = (ym: string) => fmt.dateTime(new Date(`${ym}-15T12:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" });

  // 6. Hors budget
  const off = offBudget(data.cats.map((c) => ({ projectId: String(c.project_id), category: c.category ? String(c.category) : null,
    committed: String(c.committed), budget: c.budget === null ? null : String(c.budget), hasBudget: Boolean(c.has_budget) })));

  const others = (list: string[]) => (list.length ? tf("today.dash.otherCurrencies", { list: list.join(", ") }) : null);

  return (
    <div className="space-y-4">
      <p className="rounded-xl border border-border bg-surface-2 px-4 py-2 text-sm text-muted">{t("disclaimer")}</p>
      {data.truncated && <p role="alert" className="text-sm text-warn">{t("truncated", { n: MAX_PROJECTS })}</p>}

      <Panel id="tresorerie-previsionnelle" title={t("cash.title")}>
        {!main ? <p className="text-sm text-muted">{t("cash.none")}</p> : <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile label={t("cash.today")} value={money(main.opening, main.currency)} sub={main.hasBank ? t("cash.todaySub") : t("cash.noBank")} href={withEntity("/finance?view=banque")} />
            {HORIZONS.map((h) => (
              <StatTile key={h} label={t("cash.at", { n: h, date: day(plusDays(h)) })} value={money(main.balance[h], main.currency)}
                sub={t("cash.flowsSub", { in: money(main.inflows[h], main.currency), out: money(main.outflows[h].abs(), main.currency) })}
                trend={main.balance[h].isNegative() ? { text: t("cash.negative"), tone: "danger" } : null} />
            ))}
          </div>
          <ul className="mt-3 space-y-1 text-sm text-muted">
            {main.overdueIn.gt(0) && <li>{t("cash.overdueIn", { amount: money(main.overdueIn, main.currency) })}</li>}
            {!main.undatedOut.isZero() && <li>{t("cash.undatedOut", { amount: money(main.undatedOut.abs(), main.currency) })}</li>}
            {main.undatedIn.gt(0) && <li>{t("cash.undatedIn", { amount: money(main.undatedIn, main.currency) })}</li>}
            {!main.laterIn.plus(main.laterOut).isZero() && <li>{t("cash.later", { in: money(main.laterIn, main.currency), out: money(main.laterOut.abs(), main.currency) })}</li>}
            {cash.length > 1 && <li>{t("cash.others")} {cash.slice(1).map((c) => `${c.currency} : ${HORIZONS.map((h) => `J+${h} ${money(c.balance[h], c.currency)}`).join(" · ")}`).join(" ; ")}</li>}
          </ul>
          <p className="mt-2 text-xs text-muted">{t("cash.method")}</p>
        </>}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel id="besoin-financement" title={t("need.title")}>
          {needs.length === 0 ? <p className="text-sm text-muted">{t("need.none")}</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1">{t("project")}</th><th className="py-1 text-right">{t("need.need")}</th><th className="py-1 text-right">{t("need.toInvoice")}</th></tr></thead>
              <tbody className="divide-y divide-border">
                {needs.slice(0, 10).map((r) => (
                  <tr key={r.id}>
                    <td className="py-1.5"><Link href={`/projects/${r.id}?tab=finances`} className="font-medium text-fg hover:underline">{r.code}</Link> <span className="text-muted">{r.title}</span></td>
                    <td className="py-1.5 text-right font-semibold tabular-nums text-danger">{money(r.need.need, r.ccy)}</td>
                    <td className={cn("py-1.5 text-right tabular-nums", r.need.coveredByBilling ? "text-fg" : "text-warn")}>{money(r.need.remainingToInvoice, r.ccy)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {needs.length > 10 && <p className="mt-1 text-xs text-muted">{tf("today.more", { n: needs.length - 10 })}</p>}
          <p className="mt-2 text-xs text-muted">{t("need.method")}</p>
        </Panel>

        <Panel id="marge-finale" title={t("margin.title")} link={{ href: withEntity("/finance?view=synthese"), label: tf("common.seeAll") }}>
          {margins.length === 0 ? <p className="text-sm text-muted">{t("margin.none")}</p> : <>
            {negative > 0 && <p className="mb-2 text-sm font-medium text-danger">{t("margin.negative", { n: negative })}</p>}
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1">{t("project")}</th><th className="py-1 text-right">{t("margin.cost")}</th><th className="py-1 text-right">{t("margin.margin")}</th></tr></thead>
              <tbody className="divide-y divide-border">
                {margins.slice(0, 10).map((r) => (
                  <tr key={r.id}>
                    <td className="py-1.5"><Link href={`/projects/${r.id}?tab=finances`} className="font-medium text-fg hover:underline">{r.code}</Link> <span className="text-muted">{r.title}</span></td>
                    <td className="py-1.5 text-right tabular-nums">{money(r.f.estimatedFinalCost, r.ccy)}</td>
                    <td className={cn("py-1.5 text-right font-semibold tabular-nums", r.f.margin!.isNegative() ? "text-danger" : "text-fg")}>
                      {money(r.f.margin, r.ccy)}{r.f.marginRate !== null && <span className="ml-1 text-xs font-normal text-muted">({pct(r.f.marginRate.toNumber())})</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {margins.length > 10 && <p className="mt-1 text-xs text-muted">{tf("today.more", { n: margins.length - 10 })}</p>}
          </>}
          <p className="mt-2 text-xs text-muted">{showHr ? t("margin.method") : t("margin.methodNoHr")}</p>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel id="creances-anciennete" title={t("aging.title")} link={{ href: withEntity("/finance?view=creances"), label: tf("common.seeAll") }}>
          {aging.length === 0 ? <p className="text-sm text-muted">{t("aging.none")}</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1">{t("currency")}</th>{AGING_BUCKETS.map((b) => <th key={b} className="py-1 text-right">{t(`aging.${b}`)}</th>)}</tr></thead>
              <tbody className="divide-y divide-border">
                {aging.map((a) => (
                  <tr key={a.currency}>
                    <td className="py-1.5 font-medium">{a.currency}</td>
                    {AGING_BUCKETS.map((b) => <td key={b} data-bucket={b} className={cn("py-1.5 text-right tabular-nums", a[b].isZero() || b === "notDue" ? "text-fg" : b === "noDueDate" ? "text-warn" : "text-danger")}>{a[b].isZero() ? "—" : money(a[b], a.currency)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {aging.some((a) => !a.noDueDate.isZero()) && <p className="mt-2 text-xs text-warn">{t("aging.noDueNote")}</p>}
        </Panel>

        <Panel id="concentration" title={t("conc.title")}>
          {!conc || conc.rows.length === 0 ? <p className="text-sm text-muted">{t("aging.none")}</p> : <>
            {conc.alert && <p className="mb-2 text-sm font-medium text-warn">{t("conc.alert", { org: conc.rows[0]!.org, share: pct(conc.topShare) })}</p>}
            <ul className="space-y-2" aria-label={t("conc.chart", { currency: recvCcy! })}>
              {[...conc.rows, ...(conc.others ? [{ orgId: "", org: t("conc.others", { n: conc.others.clients }), open: conc.others.open, share: conc.others.share, count: 0 }] : [])].map((r) => (
                <li key={r.orgId || "others"} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-2 text-sm" title={`${r.org} : ${money(r.open, recvCcy!)} (${pct(r.share)})`}>
                  {r.orgId ? <Link href={`/resources/organizations/${r.orgId}`} className="truncate text-fg hover:underline">{r.org}</Link> : <span className="truncate text-muted">{r.org}</span>}
                  <span className="h-3 rounded-r bg-surface-2"><span className="block h-3 rounded-r bg-accent" style={{ width: `${Math.max(2, r.share * 100)}%` }} /></span>
                  <span className="tabular-nums text-fg">{money(r.open, recvCcy!)} · {pct(r.share)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted">{[t("conc.sub", { n: conc.clients, total: money(conc.total, recvCcy!) }), others(aging.slice(1).map((a) => a.currency))].filter(Boolean).join(" · ")}</p>
          </>}
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {hr && (
          <Panel id="rh-previsionnel" title={t("hr.title")}>
            {hr.byCurrency.length === 0 ? <p className="text-sm text-muted">{t("hr.none")}</p> : (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted"><th className="py-1">{t("currency")}</th>{hr.months.map((m) => <th key={m} className="py-1 text-right">{monthLabel(m)}</th>)}<th className="py-1 text-right">{t("hr.total")}</th></tr></thead>
                <tbody className="divide-y divide-border">
                  {hr.byCurrency.map((r) => (
                    <tr key={r.currency}><td className="py-1.5 font-medium">{r.currency}</td>
                      {r.values.map((v, i) => <td key={i} className="py-1.5 text-right tabular-nums">{money(v, r.currency)}</td>)}
                      <td className="py-1.5 text-right font-semibold tabular-nums">{money(r.total, r.currency)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-2 text-xs text-muted">{t("hr.method")}</p>
          </Panel>
        )}

        <Panel id="hors-budget" title={t("off.title")} className={hr ? undefined : "lg:col-span-2"}>
          {off.length === 0 ? <p className="text-sm text-muted">{t("off.none")}</p> : (<>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1">{t("project")}</th><th className="py-1">{t("off.category")}</th><th className="py-1 text-right">{t("off.committed")}</th><th className="py-1 text-right">{t("off.over")}</th></tr></thead>
              <tbody className="divide-y divide-border">
                {off.slice(0, 15).map((o, i) => {
                  const p = code.get(o.projectId);
                  return (
                    <tr key={`${o.projectId}-${o.category}-${i}`}>
                      <td className="py-1.5">{p ? <Link href={`/projects/${p.id}?tab=finances`} className="font-medium text-fg hover:underline">{p.code}</Link> : "—"}</td>
                      <td className="py-1.5">{o.category ? tf(`enums.budgetCategory.${o.category}`) : t("off.noCategory")}<span className="ml-1 text-xs text-muted">· {t(`off.reason.${o.reason}`)}</span></td>
                      <td className="py-1.5 text-right tabular-nums">{p ? money(o.committed, p.ccy) : "—"}</td>
                      <td className="py-1.5 text-right font-semibold tabular-nums text-danger">{p ? money(o.over, p.ccy) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          {off.length > 15 && <p className="mt-1 text-xs text-muted">{tf("today.more", { n: off.length - 15 })}</p>}
          </>)}
        </Panel>
      </div>
    </div>
  );
}
