import Link from "next/link";
import { ScopeNote } from "@/components/shell/scope-bar";
import { scopedFilters } from "@/lib/scope";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { ViewTabs } from "@/components/ui/view-tabs";
import { DataMenu } from "@/components/data-io/data-menu";
import { dataAccess, type IoKind } from "@/lib/data-io/engine";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { BillingChart } from "@/components/finance/billing-chart";
import { mainCurrency, projectHealth } from "@/lib/domain/today";
import { currencyRef } from "@/lib/queries/currency-ref";
import { BankImport, CloseMonth, CopyText, DeleteRow, InvoiceToPayroll, Reconcile, VatBulkBar, VatRecoveryEditor } from "@/components/finance/finance-client";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { dunningDraft, invoiceOpen, suggestReconciliations, vatIsLate, vatLateFrom, type FinInvoice, type PaymentCandidate, type VatRecoveryStatus } from "@/lib/domain/finance";
import { D, Decimal } from "@/lib/domain/money";
import { loadFinance } from "@/lib/queries/finance";
import { loadOptions } from "@/lib/queries/options";
import { VatDashboard } from "./vat-dashboard";
import { PAYROLL_MODES, PayrollOverview, type PayrollMode } from "./payroll-view";
import { FinanceDashboard } from "./finance-dashboard";
import { ForecastView } from "./forecast-view";
import { cn, isoDay } from "@/lib/utils";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("finance");
const VIEWS = ["tableau", "previsionnel", "tresorerie", "paiements", "paie", "banque", "creances", "fournisseurs", "tva", "clotures", "synthese"] as const;
type View = (typeof VIEWS)[number];
/** Trois rubriques distinctes : la trésorerie (flux d'argent), la facturation (pièces), la rentabilité (marges) — jamais mélangées. */
const GROUPS = { tableau: ["tableau"], previsionnel: ["previsionnel"], tresorerie: ["tresorerie", "paiements", "paie", "banque"], facturation: ["creances", "fournisseurs", "tva", "clotures"], rentabilite: ["synthese"] } as const satisfies Record<string, readonly View[]>;
type Group = keyof typeof GROUPS;
/** Projets agrégés par la synthèse ; au-delà, les totaux sont signalés partiels. */
const SYNTH_MAX = 2000;
type SP = { view?: string; entity?: string; account?: string; all?: string; ccy?: string; status?: string; period?: string; source?: string; mode?: string; from?: string; to?: string };

export default async function FinancePage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePage("finance.view");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const lang = (await getLocale()) === "en" ? "en" : "fr";
  const payrollView = can(user.role, "hr.costs");
  const asked = (VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as View) : "tableau";
  const view: View = asked === "paie" && !payrollView ? "tresorerie" : asked;
  const group = (Object.keys(GROUPS) as Group[]).find((g) => (GROUPS[g] as readonly View[]).includes(view))!;
  const sc = await scopedFilters(sp, ["entity"] as const);
  const entity = sc.entity;
  const ccyRef = await currencyRef(entity);
  const canEdit = can(user.role, "finance.edit");
  // Barre « Fichiers » : paiements → payment ; pièces (créances, fournisseurs, TVA, clôtures) → invoice ; autres vues : dépôt seul
  const ioKind: IoKind | null = view === "paiements" ? "payment" : view === "creances" || view === "fournisseurs" || view === "tva" || view === "clotures" ? "invoice" : null;
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy });
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const today = await serverToday();
  // TVA : filtre statut (ouvertes par défaut ; « all=1 » conservé pour les anciens liens) et période de déclaration
  const vatStatus = (["a_recuperer", "declaree", "recuperee", "non_recuperable", "all", "open"] as const).find((x) => x === sp.status) ?? (sp.all === "1" ? "all" : "open");
  // Paie : par personne (défaut), par projet ou versements ; période en mois (défaut : début d'année → mois courant)
  const payrollMode = (PAYROLL_MODES as readonly string[]).includes(sp.mode ?? "") ? (sp.mode as PayrollMode) : "personnes";
  const payFrom = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.from ?? "") ? sp.from! : `${today.slice(0, 4)}-01`;
  const payTo = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.to ?? "") ? sp.to! : today.slice(0, 7);
  const vatSource = sp.source === "facture" || sp.source === "note" ? sp.source : "all";
  const vatPeriod = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.period ?? "") ? sp.period! : null;

  const data = await dbAsCurrentUser(async (tx) => {
    const options = await loadOptions(tx, ["entities", "organizations", "bankAccounts"]);
    const r: Record<string, Record<string, unknown>[]> = {};
    let fin: Awaited<ReturnType<typeof loadFinance>> = new Map();
    if (view === "synthese" || view === "tresorerie") {
      r.projects = await tx`SELECT p.id, p.code, p.title, p.currency, p.status, le.code AS entity_code FROM projects p JOIN legal_entities le ON le.id = p.legal_entity_id
        WHERE p.archived_at IS NULL AND p.status <> 'annule' AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`} ORDER BY p.code LIMIT ${SYNTH_MAX + 1}`;
      // Au-delà de SYNTH_MAX projets, les totaux seraient partiels : signalé à l'écran (jamais tronqué en silence)
      r.truncated = r.projects.length > SYNTH_MAX ? [{}] : [];
      r.projects = r.projects.slice(0, SYNTH_MAX);
      fin = await loadFinance(tx, r.projects.map((p) => String(p.id)));
      // Vue direction : facturé / encaissé des 6 derniers mois, pipeline pondéré, TVA à récupérer, santé des projets
      // Une seule agrégation par mois et devise (au lieu de deux sous-requêtes par mois × devise)
      const entJoin = entity ? tx`p.legal_entity_id = ${entity}` : tx`true`;
      // Même périmètre que les indicateurs : projets non archivés et non annulés ; avoirs déduits ; TTC (comparable à l'encaissé)
      const liveProj = tx`p.archived_at IS NULL AND p.status <> 'annule'`;
      r.months = await tx`WITH m AS (SELECT d::date AS d, to_char(d, 'YYYY-MM') AS month FROM generate_series(date_trunc('month', current_date) - interval '5 months', date_trunc('month', current_date), interval '1 month') d),
        inv AS (SELECT date_trunc('month', i.issue_date)::date AS d, i.currency, sum(CASE WHEN i.kind = 'avoir' THEN -i.amount_ttc ELSE i.amount_ttc END) AS v
          FROM invoices i JOIN projects p ON p.id = i.project_id
          WHERE i.direction = 'client' AND i.status = 'validee' AND i.issue_date >= (SELECT min(d) FROM m) AND ${entJoin} AND ${liveProj} GROUP BY 1, 2),
        col AS (SELECT date_trunc('month', py.paid_on)::date AS d, i.currency, sum(a.amount) AS v FROM payment_allocations a JOIN payments py ON py.id = a.payment_id
          JOIN invoices i ON i.id = a.invoice_id JOIN projects p ON p.id = i.project_id
          WHERE i.direction = 'client' AND py.paid_on >= (SELECT min(d) FROM m) AND ${entJoin} AND ${liveProj} GROUP BY 1, 2),
        c AS (SELECT DISTINCT i.currency FROM invoices i WHERE i.direction = 'client' AND i.status = 'validee')
        SELECT m.month, c.currency, coalesce(inv.v, 0)::float8 AS invoiced, coalesce(col.v, 0)::float8 AS collected
        FROM m CROSS JOIN c LEFT JOIN inv ON inv.d = m.d AND inv.currency = c.currency LEFT JOIN col ON col.d = m.d AND col.currency = c.currency
        ORDER BY c.currency, m.month`;
      r.pipeline = can(user.role, "business.view") ? await tx`SELECT currency, sum(estimated_amount * coalesce(probability, 0) / 100)::float8 AS weighted, count(*)::int AS n
        FROM opportunities WHERE archived_at IS NULL AND stage IN ('detecte','qualifie','go_nogo','consultation','chiffrage','offre_envoyee','negociation') AND estimated_amount IS NOT NULL
          AND ${entity ? tx`legal_entity_id = ${entity}` : tx`true`} GROUP BY currency` : [];
      r.expected = await tx`SELECT i.id, i.number, i.status, i.currency, i.due_date::text AS due_date, i.amount_ht::float8 AS ht, p.code AS project_code, p.id AS project_id, o.name AS client,
          (i.amount_ttc - x.paid - x.credited)::float8 AS open
        FROM invoices i JOIN projects p ON p.id = i.project_id JOIN organizations o ON o.id = i.org_id
        CROSS JOIN LATERAL (SELECT coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0) AS paid,
          coalesce((SELECT sum(amount_ttc) FROM invoices c WHERE c.credited_invoice_id = i.id AND c.status = 'validee'), 0) AS credited) x
        WHERE i.direction = 'client' AND i.kind = 'facture' AND i.status IN ('brouillon','validee') AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`}
          AND (i.status = 'brouillon' OR i.amount_ttc > x.paid + x.credited)
        ORDER BY (i.status = 'brouillon') DESC, i.due_date NULLS LAST LIMIT 40`;
      r.vatOpen = await tx`SELECT i.currency, sum(i.tax_amount)::float8 AS amount FROM (WITH m AS MATERIALIZED (SELECT * FROM vat_items) SELECT * FROM m) i JOIN projects p ON p.id = i.project_id
        WHERE i.status IN ('a_recuperer','declaree') AND ${liveProj}
          AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`} GROUP BY i.currency`;
      r.health = await tx`SELECT p.id, p.status,
          (SELECT count(*)::int FROM milestones m WHERE m.project_id = p.id AND m.status NOT IN ('atteint','annule') AND m.due_date < current_date) AS late_ms,
          (SELECT count(*)::int FROM reservations x WHERE x.project_id = p.id AND x.status <> 'levee' AND x.is_blocking) AS blocking,
          (SELECT count(*)::int FROM risks k WHERE k.project_id = p.id AND k.status <> 'clos' AND k.criticity >= 15) AS crit_risks
        FROM projects p WHERE p.id = ANY(${r.projects.map((p) => String(p.id))}::uuid[])`;
    } else if (view === "creances" || view === "fournisseurs") {
      r.invoices = await tx`SELECT i.*, o.name AS org_name, p.code AS project_code, p.id AS pid,
          (SELECT coalesce(sum(amount), 0)::text FROM payment_allocations WHERE invoice_id = i.id) AS allocated,
          (SELECT coalesce(sum(amount_ttc), 0)::text FROM invoices x WHERE x.credited_invoice_id = i.id AND x.status = 'validee') AS credited
        FROM invoices i JOIN organizations o ON o.id = i.org_id JOIN projects p ON p.id = i.project_id
        WHERE i.status = 'validee' AND i.kind = 'facture' AND i.direction = ${view === "creances" ? "client" : "fournisseur"}
          AND ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`}
          AND ${view === "creances" ? tx`i.due_date < current_date` : tx`true`}
        ORDER BY i.due_date NULLS LAST LIMIT 500`;
    } else if (view === "tva") {
      // TVA des factures fournisseur validées et des notes de frais approuvées/remboursées ; absence de suivi = « à récupérer »
      r.vat = await tx`SELECT x.source, x.id, x.ref AS number, x.doc_date::text AS issue_date, x.currency, x.tax_amount::text AS tax_amount, x.party AS org_name,
          p.code AS project_code, p.id AS pid, le.code AS entity_code,
          x.status AS vat_status, x.declared_period, x.recovered_on::text AS recovered_on, x.notes AS vat_notes
        FROM (WITH m AS MATERIALIZED (SELECT * FROM vat_items) SELECT * FROM m) x JOIN projects p ON p.id = x.project_id JOIN legal_entities le ON le.id = p.legal_entity_id
        WHERE ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`}
          AND ${vatSource === "all" ? tx`true` : tx`x.source = ${vatSource}`}
          AND ${vatStatus === "all" ? tx`true` : vatStatus === "open" ? tx`x.status IN ('a_recuperer','declaree')` : tx`x.status = ${vatStatus}`}
          AND ${vatPeriod ? tx`x.declared_period = ${vatPeriod}` : tx`true`}
        ORDER BY x.doc_date LIMIT 500`;
    } else if (view === "paiements") {
      r.payments = await tx`SELECT p.*, o.name AS org_name, le.code AS entity_code, ba.name AS account_name,
          (SELECT coalesce(sum(amount), 0)::text FROM payment_allocations WHERE payment_id = p.id) AS allocated,
          (SELECT string_agg(i.number, ', ') FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id WHERE a.payment_id = p.id) AS invoices,
          EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.payment_id = p.id) AS reconciled
        FROM payments p JOIN organizations o ON o.id = p.org_id JOIN legal_entities le ON le.id = p.legal_entity_id LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id
        WHERE ${entity ? tx`p.legal_entity_id = ${entity}` : tx`true`} ORDER BY p.paid_on DESC LIMIT 300`;
    } else if (view === "paie") {
      r.runs = await tx`SELECT r.*, r.period::text AS period_iso, le.code AS entity_code,
          (SELECT count(*)::int FROM payroll_lines WHERE run_id = r.id) AS n_lines,
          (SELECT coalesce(sum(amount), 0)::text FROM payroll_payments WHERE run_id = r.id) AS paid,
          (SELECT json_agg(json_build_object('id', pp.id, 'paid_on', pp.paid_on, 'amount', pp.amount, 'reference', pp.reference,
             'reconciled', EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.payroll_payment_id = pp.id)) ORDER BY pp.paid_on)
           FROM payroll_payments pp WHERE pp.run_id = r.id) AS payments
        FROM payroll_runs r JOIN legal_entities le ON le.id = r.legal_entity_id
        WHERE ${entity ? tx`r.legal_entity_id = ${entity}` : tx`true`} ORDER BY r.period DESC, le.code, r.reference LIMIT 300`;
    } else if (view === "banque") {
      r.accounts = await tx`SELECT a.*, le.code AS entity_code, (a.opening_balance + coalesce((SELECT sum(amount) FROM bank_transactions WHERE bank_account_id = a.id AND booked_on >= a.opening_date), 0))::text AS balance,
          (SELECT count(*)::int FROM bank_transactions WHERE bank_account_id = a.id AND payment_id IS NULL AND payroll_payment_id IS NULL) AS pending
        FROM bank_accounts a JOIN legal_entities le ON le.id = a.legal_entity_id WHERE a.archived_at IS NULL ORDER BY a.name`;
      const acc = r.accounts.find((a) => a.id === sp.account) ?? r.accounts[0];
      if (acc) {
        r.current = [acc];
        r.txs = await tx`SELECT bt.*, coalesce(p.reference, pp.reference) AS pay_ref, o.name AS pay_org, pr.reference AS payroll_ref
          FROM bank_transactions bt LEFT JOIN payments p ON p.id = bt.payment_id LEFT JOIN organizations o ON o.id = p.org_id
          LEFT JOIN payroll_payments pp ON pp.id = bt.payroll_payment_id LEFT JOIN payroll_runs pr ON pr.id = pp.run_id
          WHERE bt.bank_account_id = ${acc.id as string} ORDER BY bt.booked_on DESC, bt.created_at DESC LIMIT 300`;
        r.candidates = await tx`SELECT p.id, p.paid_on::text AS paid_on, p.amount::text AS amount, p.direction, p.reference, o.name AS org_name FROM payments p JOIN organizations o ON o.id = p.org_id
          WHERE p.currency = ${acc.currency as string} AND p.legal_entity_id = ${acc.legal_entity_id as string} AND NOT EXISTS (SELECT 1 FROM bank_transactions WHERE payment_id = p.id)`;
        // Paiements de paie (rôles habilités) : candidats au rapprochement, identifiant préfixé
        if (payrollView) r.candidates.push(...await tx`SELECT 'paie:' || pp.id AS id, pp.paid_on::text AS paid_on, pp.amount::text AS amount, 'decaissement' AS direction,
            pp.reference, ${t("finance.payroll.title")} || ' ' || r.reference AS org_name
          FROM payroll_payments pp JOIN payroll_runs r ON r.id = pp.run_id
          WHERE r.currency = ${acc.currency as string} AND pp.legal_entity_id = ${acc.legal_entity_id as string} AND NOT EXISTS (SELECT 1 FROM bank_transactions WHERE payroll_payment_id = pp.id)`);
      }
    } else if (view === "tableau" || view === "previsionnel") {
      // Tableau de bord : données chargées par FinanceDashboard
    } else {
      r.closures = await tx`SELECT c.*, le.code AS entity_code, u.full_name AS author FROM period_closures c JOIN legal_entities le ON le.id = c.legal_entity_id
        LEFT JOIN users u ON u.id = c.created_by ORDER BY c.month DESC, le.code`;
    }
    return { options, r, fin };
  });
  const { options, r, fin } = data;

  const entityFilter = (
    <>
    <ScopeNote applied={sc.applied} />
    <form method="get" className="mb-4 flex flex-wrap items-end gap-2 text-sm">
      <input type="hidden" name="view" value={view} />
      <select name="entity" defaultValue={entity ?? ""} aria-label={t("fields.legal_entity_id")} className="h-9 rounded-md border border-border bg-surface px-2">
        <option value="">{t("fields.legal_entity_id")} : {t("common.all")}</option>
        {(options.entities ?? []).map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
      </select>
      <button type="submit" className="h-9 rounded-md border border-border bg-surface px-3 hover:bg-surface-2">{t("common.apply")}</button>
    </form>
    </>
  );

  return (
    <>
      <PageHeader title={t("finance.title")} actions={<div className="flex flex-wrap items-end gap-2">
        {ioKind ? <DataMenu kind={ioKind} {...dataAccess(user.role, ioKind)} /> : <DataMenu canImport={false} canDeposit={can(user.role, "inbox.use")} />}
        <form method="get" action="/finance/export" className="flex flex-wrap items-end gap-2 text-sm">
          {entity && <input type="hidden" name="entity" value={entity} />}
          <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.from")}</span><input type="date" name="from" required defaultValue={`${today.slice(0, 4)}-01-01`} className="h-9 rounded-md border border-border bg-surface px-2" /></label>
          <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.to")}</span><input type="date" name="to" required defaultValue={today} className="h-9 rounded-md border border-border bg-surface px-2" /></label>
          <button type="submit" className="h-9 rounded-md border border-border bg-surface px-3 hover:bg-surface-2">{t("finance.export")}</button>
        </form>
      </div>} />
      <ViewTabs label={t("finance.title")} current={group}
        tabs={(Object.keys(GROUPS) as Group[]).map((g) => ({ key: g, label: g === "tableau" ? t("financeDash.tab") : t(`finance.groups.${g}`), href: `/finance?view=${GROUPS[g][0]}${entity ? `&entity=${entity}` : ""}` }))}
        sub={group === "tableau" || group === "previsionnel" ? undefined : { current: view, tabs: GROUPS[group].filter((v) => v !== "paie" || payrollView).map((v) => ({ key: v, label: t(`finance.views.${v}`), href: `/finance?view=${v}${entity ? `&entity=${entity}` : ""}` })) }} />

      {view === "tableau" && <>{entityFilter}<FinanceDashboard entity={entity} /></>}
      {view === "previsionnel" && <>{entityFilter}<ForecastView entity={entity} showHr={payrollView} /></>}

      {(view === "synthese" || view === "tresorerie") && (() => {
        const rows = (r.projects ?? []).map((p) => ({ p, f: fin.get(String(p.id))! })).filter((x) => x.f);
        const truncated = (r.truncated ?? []).length > 0;
        const active = rows.filter(({ f }) => !f.contracted.isZero() || !f.committed.isZero() || !f.invoiced.isZero() || f.budget);
        const byCcy = new Map<string, Record<string, Decimal>>();
        for (const { p, f } of active) {
          const c = byCcy.get(String(p.currency)) ?? { contracted: D(0), invoiced: D(0), invoicedTtc: D(0), collected: D(0), committed: D(0), treasury: D(0), receivableDue: D(0), payableOpen: D(0) };
          for (const k of Object.keys(c)) c[k] = c[k]!.plus((f as unknown as Record<string, Decimal>)[k]!);
          byCcy.set(String(p.currency), c);
        }
        const ccys = [...byCcy.keys()];
        // Devise affichée : jamais choisie en comparant des montants bruts de devises différentes
        const ccy = sp.ccy && byCcy.has(sp.ccy) ? sp.ccy
          : (mainCurrency(active.map(({ p, f }) => ({ currency: String(p.currency), amount: Math.abs(f.contracted.toNumber()) + Math.abs(f.committed.toNumber()) + 1 })), ccyRef).currency ?? null);
        const k = ccy ? byCcy.get(ccy)! : null;
        const months = ccy ? (r.months ?? []).filter((m) => m.currency === ccy).map((m) => ({ month: String(m.month), invoiced: Number(m.invoiced), collected: Number(m.collected) })) : [];
        const vat = (r.vatOpen ?? []).find((x) => x.currency === ccy);
        const health = new Map((r.health ?? []).map((h) => [String(h.id), projectHealth({ status: String(h.status), blocking: Number(h.blocking), late_ms: Number(h.late_ms), crit_risks: Number(h.crit_risks) })]));
        let mSum = D(0), mRev = D(0);
        for (const { p, f } of active) if (String(p.currency) === ccy && f.margin) { mSum = mSum.plus(f.margin); mRev = mRev.plus(f.contracted); }
        const marginRate = mRev.isZero() ? null : mSum.div(mRev).mul(100).toNumber();
        const expected = (r.expected ?? []).filter((x) => x.currency === ccy).slice(0, 6);
        // Encaissé (TTC) rapporté au facturé TTC, avoirs déduits (et non au facturé HT)
        const collectedPct = k && k.invoicedTtc!.gt(0) ? Math.min(100, k.collected!.div(k.invoicedTtc!).mul(100).toNumber()) : null;
        const cols = view === "tresorerie" ? ["collected", "payableOpen", "receivableDue", "treasury"] : ["contracted", "invoiced", "committed"];
        const tile = (label: string, val: string, sub?: React.ReactNode, tone?: string) => (
          <Card><p className="text-xs text-muted">{label}</p><p className={cn("mt-1 text-2xl font-semibold tabular-nums", tone)}>{val}</p>{sub ? <div className="mt-1 text-xs text-muted">{sub}</div> : null}</Card>
        );
        return (
          <>
            {entityFilter}
            {truncated && <p role="status" className="mb-3 rounded-lg bg-warn/10 p-3 text-sm text-warn">{t("finance.synthTruncated", { n: SYNTH_MAX })}</p>}
            {k && ccy && (
              <section className="mb-4 space-y-4" aria-label={t("finance.direction.title")}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-xs text-muted">{t("finance.direction.currency")}</span>
                  {ccys.map((c) => <Link key={c} href={`/finance?view=${view}&ccy=${c}${entity ? `&entity=${entity}` : ""}`} aria-current={c === ccy ? "page" : undefined}
                    className={cn("rounded-full border px-2.5 py-0.5 text-xs", c === ccy ? "border-accent bg-accent/10 font-medium" : "border-border hover:bg-surface-2")}>{c}</Link>)}
                </div>
                {view === "tresorerie" ? (
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                    {tile(t("finance.kpi.collected"), money(k.collected!.toString(), ccy), collectedPct !== null
                      ? <><div className="h-1.5 overflow-hidden rounded bg-surface-2"><div className="h-full bg-accent" style={{ width: `${collectedPct}%` }} /></div><span>{t("finance.direction.collectedPct", { pct: fmt.number(collectedPct, { maximumFractionDigits: 0 }) })}</span></> : undefined)}
                    {tile(t("finance.kpi.receivableDue"), money(k.receivableDue!.toString(), ccy), <Link href="/finance?view=creances" className="text-accent hover:underline">{t("finance.views.creances")}</Link>, k.receivableDue!.gt(0) ? "text-danger" : undefined)}
                    {tile(t("finance.kpi.treasury"), money(k.treasury!.toString(), ccy), t("finance.direction.treasuryHint"), k.treasury!.isNegative() ? "text-danger" : undefined)}
                    {tile(t("finance.vat.title"), vat ? money(String(vat.amount), ccy) : money("0", ccy), <Link href="/finance?view=tva" className="text-accent hover:underline">{t("finance.views.tva")}</Link>, vat ? "text-warn" : undefined)}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                    {tile(t("finance.kpi.contracted"), money(k.contracted!.toString(), ccy))}
                    {tile(t("finance.kpi.invoiced"), money(k.invoiced!.toString(), ccy))}
                    {tile(t("finance.kpi.committed"), money(k.committed!.toString(), ccy))}
                    {tile(t("finance.direction.margin"), marginRate === null ? "—" : `${fmt.number(marginRate, { maximumFractionDigits: 1 })} %`,
                      marginRate === null ? t("finance.direction.marginNone") : t("finance.direction.marginSub", { amount: money(mSum.toString(), ccy) }))}
                  </div>
                )}
                <p className="text-xs text-muted">{t(view === "tresorerie" ? "finance.groups.tresorerieHint" : "finance.groups.rentabiliteHint")}</p>
                {view === "tresorerie" && months.length > 0 && (
                  <Card><p className="mb-2 text-sm font-medium">{t("finance.chart.title", { currency: ccy })}</p><BillingChart months={months} currency={ccy} /></Card>
                )}
                {view === "tresorerie" && <Card>
                  <p className="mb-3 text-sm font-medium">{t("finance.direction.expected")}</p>
                  {expected.length === 0 ? <p className="text-sm text-muted">{t("finance.direction.expectedEmpty")}</p> : (
                    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {expected.map((x) => {
                        const late = x.status === "validee" && x.due_date && String(x.due_date) < today;
                        return (
                          <li key={String(x.id)} className="space-y-1">
                            <Link href={`/finance/invoices/${x.id}`} className="block font-mono text-xs text-muted hover:underline">{String(x.project_code)} · {String(x.number)}</Link>
                            <p className="text-lg font-semibold tabular-nums">{money(String(x.status === "brouillon" ? x.ht : x.open), ccy)}{x.status === "brouillon" ? " HT" : ""}</p>
                            <Badge tone={x.status === "brouillon" ? "warn" : late ? "danger" : "neutral"}>
                              {x.status === "brouillon" ? t("finance.direction.toIssue") : late ? t("finance.direction.lateSince", { date: d(x.due_date) }) : x.due_date ? t("finance.direction.dueOn", { date: d(x.due_date) }) : t("finance.direction.noDue")}
                            </Badge>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Card>}
              </section>
            )}
            {byCcy.size > 0 && (
              <Card className="mb-4">
                <p className="mb-2 text-xs text-muted">{t("finance.byCurrency")}</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs text-muted"><tr><th className="py-1 pr-3">{t("fields.currency")}</th>
                      {cols.map((k) => <th key={k} className="py-1 pr-3 text-right">{t(`finance.kpi.${k}`)}</th>)}</tr></thead>
                    <tbody>{[...byCcy.entries()].map(([ccy, c]) => (
                      <tr key={ccy} className="border-t border-border"><td className="py-1 pr-3 font-medium">{ccy}</td>
                        {cols.map((k) => <td key={k} className={cn("py-1 pr-3 text-right", k === "receivableDue" && c[k]!.gt(0) && "text-danger")}>{money(c[k]!.toString(), ccy)}</td>)}
                      </tr>))}</tbody>
                  </table>
                </div>
              </Card>
            )}
            {view === "synthese" && (active.length === 0 ? <EmptyState title={t("finance.projectsEmpty")} /> : (
              <DataTable rows={active} rowKey={(x) => String(x.p.id)} rowClassName={(x) => (x.f.overBudget ? "bg-danger/5" : undefined)} columns={[
                { key: "p", header: t("projects.title"), render: ({ p }) => <Link href={`/projects/${p.id}?tab=finances`} className="hover:underline"><span className="font-mono text-xs text-muted">{String(p.code)}</span> {String(p.title)}<span className="block text-xs text-muted">{String(p.entity_code)} · {String(p.currency)}</span></Link> },
                { key: "c", header: t("finance.kpi.contracted"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: ({ p, f }) => money(f.contracted.toString(), String(p.currency)) },
                { key: "i", header: t("finance.kpi.invoiced"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: ({ p, f }) => money(f.invoiced.toString(), String(p.currency)) },
                { key: "e", header: t("finance.kpi.committed"), className: "text-right whitespace-nowrap", render: ({ p, f }) => <span className={f.overBudget ? "text-danger" : undefined}>{money(f.committed.toString(), String(p.currency))}{f.budget ? <span className="block text-xs text-muted">/ {money(f.budget.toString(), String(p.currency))}</span> : null}</span> },
                { key: "m", header: t("finance.kpi.margin"), className: "text-right whitespace-nowrap", render: ({ p, f }) => f.margin ? <>{money(f.margin.toString(), String(p.currency))}<span className="block text-xs text-muted">{fmt.number(f.marginRate!.mul(100).toNumber(), { maximumFractionDigits: 1 })} %</span></> : "—" },
                { key: "h", header: t("finance.direction.health"), render: ({ p }) => { const h = health.get(String(p.id)) ?? "ok";
                  return <Badge tone={h === "critique" ? "danger" : h === "vigilance" ? "warn" : "ok"}>{t(`planning.health.${h}`)}</Badge>; } },
              ]} />
            ))}
            {view === "tresorerie" && active.length === 0 && <EmptyState title={t("finance.projectsEmpty")} />}
            {view === "tresorerie" && active.length > 0 && (
              <DataTable rows={active} rowKey={(x) => String(x.p.id)} columns={[
                { key: "p", header: t("projects.title"), render: ({ p }) => <Link href={`/projects/${p.id}?tab=finances`} className="hover:underline"><span className="font-mono text-xs text-muted">{String(p.code)}</span> {String(p.title)}<span className="block text-xs text-muted">{String(p.entity_code)} · {String(p.currency)}</span></Link> },
                { key: "col", header: t("finance.kpi.collected"), className: "text-right whitespace-nowrap", render: ({ p, f }) => money(f.collected.toString(), String(p.currency)) },
                { key: "pay", header: t("finance.kpi.payableOpen"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: ({ p, f }) => money(f.payableOpen.toString(), String(p.currency)) },
                { key: "r", header: t("finance.kpi.receivableDue"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: ({ p, f }) => <span className={f.receivableDue.gt(0) ? "text-danger" : undefined}>{money(f.receivableDue.toString(), String(p.currency))}</span> },
                { key: "t", header: t("finance.kpi.treasury"), className: "text-right whitespace-nowrap", render: ({ p, f }) => <span className={f.treasury.isNegative() ? "text-danger" : undefined}>{money(f.treasury.toString(), String(p.currency))}</span> },
              ]} />
            )}
          </>
        );
      })()}

      {(view === "creances" || view === "fournisseurs") && (() => {
        const rows = (r.invoices ?? []).map((i) => ({ i, open: invoiceOpen(i as unknown as FinInvoice) })).filter((x) => x.open.gt(0));
        return (
          <>
            {entityFilter}
            {rows.length === 0 ? <EmptyState title={t(view === "creances" ? "finance.receivables.empty" : "finance.payables.empty")} /> : (
              <DataTable rows={rows} rowKey={(x) => String(x.i.id)} columns={[
                { key: "n", header: t("fields.number"), render: ({ i }) => <Link href={`/projects/${i.pid}?tab=finances`} className="hover:underline"><span className="font-medium">{String(i.number)}</span><span className="block text-xs text-muted">{String(i.org_name)} · {String(i.project_code)}</span></Link> },
                { key: "due", header: t("fields.due_date"), className: "whitespace-nowrap", render: ({ i }) => {
                  const late = i.due_date && isoDay(i.due_date) < today ? Math.floor((Date.parse(today) - Date.parse(isoDay(i.due_date))) / 86_400_000) : 0;
                  return <>{d(i.due_date)}{late > 0 ? <span className="block"><Badge tone="danger">{t("finance.receivables.daysLate", { n: late })}</Badge></span> : null}</>;
                } },
                { key: "ttc", header: t("fields.amount_ttc"), hideOnMobile: true, className: "text-right whitespace-nowrap", render: ({ i }) => money(i.amount_ttc, String(i.currency)) },
                { key: "open", header: t("finance.invoices.open"), className: "text-right whitespace-nowrap font-medium", render: ({ i, open }) => money(open.toString(), String(i.currency)) },
                ...(view === "fournisseurs" && canEdit && payrollView ? [{ key: "paie", header: "", className: "text-right", render: ({ i }: { i: Record<string, unknown> }) =>
                  <InvoiceToPayroll invoiceId={String(i.id)} number={String(i.number)} /> }] : []),
                { key: "draft", header: "", render: ({ i, open }) => view === "creances" ? <CopyText label={t("finance.invoices.dunning")}
                  text={dunningDraft({ number: String(i.number), issue_date: d(i.issue_date), due_date: d(i.due_date), open: fmt.number(open.toNumber(), { minimumFractionDigits: 2 }), currency: String(i.currency) }, String(i.org_name), lang)} /> : null },
              ]} />
            )}
          </>
        );
      })()}

      {view === "tva" && (() => {
        const rows = (r.vat ?? []).map((v) => ({ v, late: vatIsLate(String(v.issue_date), v.vat_status as VatRecoveryStatus, today) }));
        const open = rows.filter(({ v }) => v.vat_status === "a_recuperer" || v.vat_status === "declaree");
        const totals = new Map<string, Decimal>();
        for (const { v } of open) totals.set(String(v.currency), (totals.get(String(v.currency)) ?? D(0)).plus(String(v.tax_amount)));
        const lateCount = rows.filter((x) => x.late).length;
        return (
          <>
            {entityFilter}
            <VatDashboard entity={entity} today={today} />
            <form method="get" action="/finance" className="mb-3 flex flex-wrap items-end gap-2 text-sm">
              <input type="hidden" name="view" value="tva" />
              {entity && <input type="hidden" name="entity" value={entity} />}
              <label className="space-y-0.5"><span className="block text-xs text-muted">{t("fields.status")}</span>
                <select name="status" defaultValue={vatStatus} className="h-9 rounded-md border border-border bg-surface px-2">
                  {(["open", "a_recuperer", "declaree", "recuperee", "non_recuperable", "all"] as const).map((x) =>
                    <option key={x} value={x}>{x === "open" || x === "all" ? t(`finance.vat.filter.${x}`) : t(`enums.vatRecovery.${x}`)}</option>)}
                </select></label>
              <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.vat.source")}</span>
                <select name="source" defaultValue={vatSource} className="h-9 rounded-md border border-border bg-surface px-2">
                  {(["all", "facture", "note"] as const).map((x) => <option key={x} value={x}>{t(`finance.vat.sources.${x}`)}</option>)}
                </select></label>
              <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.vat.period")}</span>
                <input type="month" name="period" defaultValue={vatPeriod ?? ""} className="h-9 rounded-md border border-border bg-surface px-2" /></label>
              <button type="submit" className="h-9 rounded-md border border-border bg-surface px-3 hover:bg-surface-2">{t("common.apply")}</button>
            </form>
            {totals.size > 0 && (
              <p className="mb-2 text-xs text-muted">{t("finance.vat.listTotal")} : {[...totals].map(([ccy, amt]) => money(amt.toString(), ccy)).join(" · ")}
                {lateCount > 0 ? <span className="text-danger"> · {t("finance.vat.lateCount")} : {lateCount}</span> : null}</p>
            )}
            {canEdit && rows.length > 0 && <VatBulkBar formId="tva-groupe" />}
            {rows.length === 0 ? <EmptyState title={t("finance.vat.empty")} /> : (
              <DataTable rows={rows} rowKey={(x) => String(x.v.id)} columns={[
                ...(canEdit ? [{ key: "sel", header: "", className: "w-8", render: ({ v }: { v: Record<string, unknown> }) =>
                  <input type="checkbox" name="ids" value={String(v.id)} form="tva-groupe" className="h-4 w-4" aria-label={t("finance.vat.select", { number: String(v.number) })} /> }] : []),
                { key: "n", header: t("finance.vat.item"), render: ({ v }) => <Link href={v.source === "note" ? `/finance/expenses/${v.id}` : `/finance/invoices/${v.id}`} className="hover:underline">
                  {v.source === "note" && <span className="block text-xs text-muted">{t("finance.vat.noteBadge")}</span>}
                  <span className="font-medium">{String(v.number)}</span><span className="block text-xs text-muted">{[v.org_name, v.project_code, v.entity_code].filter(Boolean).map(String).join(" · ")}</span></Link> },
                { key: "date", header: t("fields.issue_date"), className: "whitespace-nowrap", render: ({ v, late }) => <>{d(v.issue_date)}{late
                  ? <span className="block"><Badge tone="danger">{t("finance.vat.late", { date: d(vatLateFrom(String(v.issue_date))) })}</Badge></span> : null}</> },
                { key: "tva", header: t("fields.tax_amount"), className: "text-right whitespace-nowrap font-medium", render: ({ v }) => money(v.tax_amount, String(v.currency)) },
                { key: "st", header: t("fields.status"), render: ({ v }) => <>
                  <Badge tone={v.vat_status === "recuperee" ? "ok" : v.vat_status === "declaree" ? "info" : v.vat_status === "non_recuperable" ? "neutral" : "warn"}>{t(`enums.vatRecovery.${v.vat_status}`)}</Badge>
                  <span className="block text-xs text-muted">{[v.declared_period ? t("finance.vat.declaredIn", { period: String(v.declared_period) }) : null, v.recovered_on ? d(v.recovered_on) : null].filter(Boolean).join(" · ")}</span></> },
                ...(canEdit ? [{ key: "edit", header: "", className: "text-right", render: ({ v }: { v: Record<string, unknown> }) =>
                  <VatRecoveryEditor invoiceId={String(v.id)} label={String(v.number)} status={v.vat_status as VatRecoveryStatus}
                    period={(v.declared_period as string) ?? null} recoveredOn={(v.recovered_on as string) ?? null} notes={(v.vat_notes as string) ?? null} /> }] : []),
              ]} />
            )}
          </>
        );
      })()}

      {view === "paie" && (() => {
        type Pay = { id: string; paid_on: string; amount: number; reference: string | null; reconciled: boolean };
        const runs = (r.runs ?? []).map((x) => ({ x, open: D(String(x.amount)).minus(String(x.paid)) }));
        const totals = new Map<string, Decimal>();
        for (const { x, open } of runs) if (open.gt(0)) totals.set(String(x.currency), (totals.get(String(x.currency)) ?? D(0)).plus(open));
        const month = (v: unknown) => fmt.dateTime(new Date(`${String(v).slice(0, 10)}T00:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" });
        return (
          <>
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <form method="get" action="/finance" className="flex flex-wrap items-end gap-2 text-sm">
                <input type="hidden" name="view" value="paie" /><input type="hidden" name="mode" value={payrollMode} />
                <label className="space-y-0.5"><span className="block text-xs text-muted">{t("fields.legal_entity_id")}</span>
                  <select name="entity" defaultValue={entity ?? ""} className="h-9 rounded-md border border-border bg-surface px-2">
                    <option value="">{t("common.all")}</option>
                    {(options.entities ?? []).map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
                  </select></label>
                {payrollMode !== "versements" && <>
                  <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.payroll.fromMonth")}</span>
                    <input type="month" name="from" defaultValue={payFrom} className="h-9 rounded-md border border-border bg-surface px-2" /></label>
                  <label className="space-y-0.5"><span className="block text-xs text-muted">{t("finance.payroll.toMonth")}</span>
                    <input type="month" name="to" defaultValue={payTo} className="h-9 rounded-md border border-border bg-surface px-2" /></label>
                </>}
                <button type="submit" className="h-9 rounded-md border border-border bg-surface px-3 hover:bg-surface-2">{t("common.apply")}</button>
              </form>
              {canEdit && <CreateRecordButton kind="payrollRun" title={t("finance.payroll.new")} label={t("finance.payroll.new")} options={options} />}
            </div>
            <nav className="mb-4 flex gap-1" aria-label={t("finance.payroll.title")}>
              {PAYROLL_MODES.map((m) => (
                <Link key={m} href={`/finance?view=paie&mode=${m}${entity ? `&entity=${entity}` : ""}&from=${payFrom}&to=${payTo}`} aria-current={payrollMode === m ? "page" : undefined}
                  className={cn("rounded-full px-3 py-1 text-sm", payrollMode === m ? "bg-accent/15 font-medium text-fg" : "text-muted hover:text-fg")}>{t(`finance.payroll.modes.${m}`)}</Link>
              ))}
            </nav>
            {payrollMode !== "versements" ? <PayrollOverview entity={entity} mode={payrollMode} from={payFrom} to={payTo} /> : <>
            <p className="mb-4 text-sm text-muted">{t("finance.payroll.hint")}</p>
            {totals.size > 0 && (
              <Card className="mb-4">
                <p className="mb-2 text-xs text-muted">{t("finance.payroll.totals")}</p>
                <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
                  {[...totals].map(([ccy, amt]) => <div key={ccy}><dt className="text-xs text-muted">{ccy}</dt><dd className="font-semibold">{money(amt.toString(), ccy)}</dd></div>)}
                </dl>
              </Card>
            )}
            {runs.length === 0 ? <EmptyState title={t("finance.payroll.empty")} /> : (
              <DataTable rows={runs} rowKey={({ x }) => String(x.id)} columns={[
                { key: "m", header: t("fields.period"), className: "whitespace-nowrap", render: ({ x }) => canEdit
                  ? <EditRecordTrigger kind="payrollRun" title={`${t("finance.payroll.title")} ${x.reference}`} initial={{ ...x, period: x.period_iso }} options={options}>{month(x.period_iso)}</EditRecordTrigger>
                  : month(x.period_iso) },
                { key: "ref", header: t("fields.reference"), render: ({ x }) => <><Link href={`/finance/payroll/${x.id}`} className="font-medium text-accent hover:underline">{String(x.reference)}</Link>
                  <span className="block text-xs text-muted">{Number(x.n_lines) > 0 ? t("finance.payroll.detailed", { n: Number(x.n_lines) }) : t("finance.payroll.notDetailed")}</span><span className="block text-xs text-muted">{[x.label, x.entity_code].filter(Boolean).join(" · ")}</span></> },
                { key: "amt", header: t("fields.amount"), className: "text-right whitespace-nowrap", render: ({ x }) => money(x.amount, String(x.currency)) },
                { key: "paid", header: t("finance.payroll.paid"), hideOnMobile: true, render: ({ x }) => {
                  const pays = (x.payments ?? []) as Pay[];
                  return pays.length === 0 ? "—" : <ul className="space-y-0.5 text-xs">{pays.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-1">{d(p.paid_on)} · {money(p.amount, String(x.currency))}{p.reference ? ` · ${p.reference}` : ""}
                      {p.reconciled ? <Badge tone="ok">✓</Badge> : canEdit ? <DeleteRow kind="payrollPayment" id={p.id} /> : null}</li>))}</ul>;
                } },
                { key: "open", header: t("finance.payroll.open"), className: "text-right whitespace-nowrap font-medium", render: ({ x, open }) =>
                  <span className={open.gt(0) ? undefined : "text-muted"}>{money(open.toString(), String(x.currency))}</span> },
                ...(canEdit ? [{ key: "act", header: "", className: "text-right", render: ({ x, open }: { x: Record<string, unknown>; open: Decimal }) => <span className="inline-flex flex-wrap justify-end gap-1">
                  {open.gt(0) && <CreateRecordButton kind="payrollPayment" title={`${t("finance.payroll.pay")} — ${x.reference}`} label={t("finance.payroll.pay")} size="sm" variant="outline"
                    context={{ run_id: String(x.id), legal_entity_id: String(x.legal_entity_id) }} defaults={{ amount: open.toString(), paid_on: today }} options={options} />}
                  {((x.payments ?? []) as Pay[]).length === 0 && <DeleteRow kind="payrollRun" id={String(x.id)} />}
                </span> }] : []),
              ]} />
            )}
            </>}
          </>
        );
      })()}

      {view === "paiements" && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-2">
            {entityFilter}
            {canEdit && <CreateRecordButton kind="payment" title={t("finance.payments.new")} label={t("finance.payments.new")} options={options} />}
          </div>
          {(r.payments ?? []).length === 0 ? <EmptyState title={t("finance.payments.empty")} /> : (
            <DataTable rows={r.payments!} rowKey={(p) => String(p.id)} columns={[
              { key: "date", header: t("fields.paid_on"), className: "whitespace-nowrap", render: (p) => canEdit
                ? <EditRecordTrigger kind="payment" title={`${t("finance.payments.title")} — ${p.org_name}`} initial={p} options={options}>{d(p.paid_on)}</EditRecordTrigger>
                : d(p.paid_on) },
              { key: "org", header: t("fields.org_id"), render: (p) => <>{String(p.org_name)}<span className="block text-xs text-muted">{t(`enums.paymentDirection.${p.direction}`)} · {String(p.entity_code)}{p.reference ? ` · ${p.reference}` : ""}</span></> },
              { key: "amt", header: t("fields.amount"), className: "text-right whitespace-nowrap", render: (p) => <span className={p.direction === "decaissement" ? "text-danger" : undefined}>{p.direction === "decaissement" ? "−" : "+"}{money(p.amount, String(p.currency))}</span> },
              { key: "alloc", header: t("finance.payments.allocated"), hideOnMobile: true, render: (p) => {
                const free = D(p.amount as string).minus(p.allocated as string);
                return <>{String(p.invoices ?? "—")}{free.gt(0) ? <span className="block"><Badge tone="warn">{t("finance.payments.unallocated")} {money(free.toString(), String(p.currency))}</Badge></span> : null}</>;
              } },
              { key: "rec", header: t("finance.bank.reconciled"), hideOnMobile: true, render: (p) => p.reconciled ? <Badge tone="ok">✓</Badge> : "—" },
              ...(canEdit ? [{ key: "del", header: "", className: "text-right", render: (p: Record<string, unknown>) => p.reconciled ? null : <DeleteRow kind="payment" id={String(p.id)} /> }] : []),
            ]} />
          )}
        </>
      )}

      {view === "banque" && (() => {
        const acc = r.current?.[0];
        const txs = r.txs ?? [];
        const suggestions = acc ? suggestReconciliations(
          txs.filter((x) => !x.payment_id && !x.payroll_payment_id).map((x) => ({ id: String(x.id), booked_on: String(x.booked_on instanceof Date ? x.booked_on.toISOString().slice(0, 10) : x.booked_on), amount: String(x.amount), label: String(x.label), reference: (x.reference as string) ?? null })),
          (r.candidates ?? []) as unknown as PaymentCandidate[]) : [];
        const sugBy = new Map(suggestions.map((s) => [s.transactionId, s]));
        const cand = new Map((r.candidates ?? []).map((c) => [String(c.id), c]));
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{t("finance.bank.accounts")}</h2>
              {canEdit && <CreateRecordButton kind="bankAccount" title={t("finance.bank.newAccount")} label={t("finance.bank.newAccount")} size="sm" variant="outline" options={options} />}
            </div>
            {(r.accounts ?? []).length === 0 ? <EmptyState title={t("finance.bank.accountsEmpty")} /> : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {r.accounts!.map((a) => (
                  <Link key={String(a.id)} href={`/finance?view=banque&account=${a.id}`} className={cn("rounded-lg border bg-surface p-3 hover:bg-surface-2", acc?.id === a.id ? "border-accent" : "border-border")}>
                    <p className="font-medium">{String(a.name)}</p>
                    <p className="text-xs text-muted">{String(a.entity_code)} · {String(a.bank ?? "")} {String(a.account_ref ?? "")}</p>
                    <p className="mt-1 text-lg font-semibold">{money(a.balance, String(a.currency))}</p>
                    {Number(a.pending) > 0 && <Badge tone="warn">{t("finance.bank.toReconcile")} : {String(a.pending)}</Badge>}
                  </Link>
                ))}
              </div>
            )}
            {acc && (
              <Card>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div><h2 className="font-medium">{t("finance.bank.transactions")} — {String(acc.name)}</h2><p className="text-xs text-muted">{t("finance.bank.balanceHint")}</p></div>
                  {canEdit && <BankImport accountId={String(acc.id)} />}
                </div>
                {txs.length === 0 ? <p className="text-sm text-muted">—</p> : (
                  <DataTable rows={txs} rowKey={(x) => String(x.id)} columns={[
                    { key: "d", header: t("finance.payments.date"), className: "whitespace-nowrap", render: (x) => d(x.booked_on) },
                    { key: "l", header: t("fields.label"), render: (x) => <>{String(x.label)}{x.reference ? <span className="block text-xs text-muted">{String(x.reference)}</span> : null}</> },
                    { key: "a", header: t("fields.amount"), className: "text-right whitespace-nowrap", render: (x) => <span className={Number(x.amount) < 0 ? "text-danger" : undefined}>{money(x.amount, String(acc.currency))}</span> },
                    { key: "r", header: t("finance.bank.reconciled"), render: (x) => {
                      if (x.payroll_payment_id) return <span className="inline-flex flex-wrap items-center gap-1"><Badge tone="ok">✓ {t("finance.payroll.bankLabel", { ref: String(x.payroll_ref ?? "") })} {String(x.pay_ref ?? "")}</Badge>{canEdit && <Reconcile transactionId={String(x.id)} paymentId={null} label={t("finance.bank.unreconcile")} />}</span>;
                      if (x.payment_id) return <span className="inline-flex flex-wrap items-center gap-1"><Badge tone="ok">✓ {String(x.pay_org ?? "")} {String(x.pay_ref ?? "")}</Badge>{canEdit && <Reconcile transactionId={String(x.id)} paymentId={null} label={t("finance.bank.unreconcile")} />}</span>;
                      const s = sugBy.get(String(x.id));
                      if (!s) return <span className="text-xs text-muted">{t("finance.bank.noSuggestion")}</span>;
                      const p = cand.get(s.paymentId)!;
                      return <span className="inline-flex flex-wrap items-center gap-1 text-xs">{t("finance.bank.suggestion")} : {String(p.org_name)} · {d(p.paid_on)} {p.reference ? `· ${p.reference}` : ""}
                        {canEdit && <Reconcile transactionId={String(x.id)} paymentId={s.paymentId} label={t("finance.bank.reconcile")} />}</span>;
                    } },
                  ]} />
                )}
              </Card>
            )}
          </div>
        );
      })()}

      {view === "clotures" && (
        <div className="space-y-4">
          <Card>
            <h2 className="mb-1 font-medium">{t("finance.close.title")}</h2>
            <p className="mb-3 text-xs text-muted">{t("finance.close.hint")}</p>
            {canEdit && <CloseMonth entities={options.entities ?? []} />}
          </Card>
          {(r.closures ?? []).length === 0 ? <EmptyState title={t("finance.close.empty")} /> : (
            <DataTable rows={r.closures!} rowKey={(c) => String(c.id)} columns={[
              { key: "m", header: t("fields.month"), render: (c) => fmt.dateTime(new Date(String(c.month)), { month: "long", year: "numeric" }) },
              { key: "e", header: t("fields.legal_entity_id"), render: (c) => String(c.entity_code) },
              { key: "a", header: "", render: (c) => <span className="text-xs text-muted">{String(c.author ?? "")} · {d(c.created_at)}</span> },
            ]} />
          )}
        </div>
      )}
    </>
  );
}
