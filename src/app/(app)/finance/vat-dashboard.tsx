import { currencyRef } from "@/lib/queries/currency-ref";
import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, MiniBars, Panel, Ring, StatTile } from "@/components/today/dashboard";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { lastMonths, mainCurrency } from "@/lib/domain/today";

/** Une période déclarée depuis plus de ce nombre de mois sans remboursement est signalée. */
const DECLARED_WAIT_MONTHS = 3;

/**
 * Finances › TVA récupérable — tableau de bord (2026-12-09) : TVA à récupérer (dont en retard), déclarée en attente de remboursement,
 * récupérée sur 12 mois, part récupérée ; « À faire maintenant » = TVA en retard à déclarer, déclaration du mois écoulé à préparer,
 * périodes déclarées non remboursées ; récupérations des 6 derniers mois et suivi par période de déclaration.
 * Factures fournisseur validées avec TVA ; pas d'addition entre devises (devise principale, les autres sont signalées).
 */
export async function VatDashboard({ entity, today }: { entity: string | null; today: string }) {
  const ccyRef = await currencyRef(entity);
  const t = await getTranslations();
  const fmt = await getFormatter();
  const months = lastMonths(today, 6);
  const prevMonth = lastMonths(today, 2)[0]!;
  const base = `/finance?view=tva${entity ? `&entity=${entity}` : ""}`;

  const data = await dbAsCurrentUser(async (tx) => {
    const scope = entity ? tx`p.legal_entity_id = ${entity}` : tx`true`;
    const refJson = JSON.stringify(ccyRef.toRef);
    const rows = await tx`SELECT i.status AS status, i.currency, count(*)::int AS n, sum(i.tax_amount)::text AS amount,
        count(*) FILTER (WHERE i.status IN ('a_recuperer','declaree') AND (i.doc_date + interval '1 month')::date < current_date)::int AS late,
        coalesce(sum(i.tax_amount) FILTER (WHERE i.status IN ('a_recuperer','declaree') AND (i.doc_date + interval '1 month')::date < current_date), 0)::text AS late_amount,
        count(*) FILTER (WHERE i.status = 'recuperee' AND i.recovered_on >= current_date - interval '12 months')::int AS rec12_n,
        coalesce(sum(i.tax_amount) FILTER (WHERE i.status = 'recuperee' AND i.recovered_on >= current_date - interval '12 months'), 0)::text AS rec12,
        count(*) FILTER (WHERE i.status = 'a_recuperer' AND to_char(i.doc_date, 'YYYY-MM') = ${prevMonth})::int AS prev_n,
        coalesce(sum(i.tax_amount) FILTER (WHERE i.status = 'a_recuperer' AND to_char(i.doc_date, 'YYYY-MM') = ${prevMonth}), 0)::text AS prev_amount
      FROM (WITH m AS MATERIALIZED (SELECT * FROM vat_items) SELECT * FROM m) i JOIN projects p ON p.id = i.project_id WHERE ${scope}
      GROUP BY 1, 2`;
    const monthly = await tx`SELECT to_char(v.recovered_on, 'YYYY-MM') AS month, v.currency, sum(v.tax_amount)::text AS amount
      FROM (WITH m AS MATERIALIZED (SELECT * FROM vat_items) SELECT * FROM m) v JOIN projects p ON p.id = v.project_id
      WHERE v.status = 'recuperee' AND v.recovered_on >= ${`${months[0]}-01`}::date AND ${scope} GROUP BY 1, 2`;
    const periods = await tx`SELECT v.declared_period AS period, v.currency, count(*)::int AS n,
        sum(v.tax_amount)::text AS declared, coalesce(sum(v.tax_amount) FILTER (WHERE v.status = 'recuperee'), 0)::text AS recovered,
        count(*) FILTER (WHERE v.status = 'declaree')::int AS waiting
      FROM (WITH m AS MATERIALIZED (SELECT * FROM vat_items) SELECT * FROM m) v JOIN projects p ON p.id = v.project_id
      WHERE v.declared_period IS NOT NULL AND v.status IN ('declaree','recuperee') AND ${scope}
      GROUP BY 1, 2 ORDER BY 1 DESC, 2 LIMIT 24`;
    // En amont : TVA pas encore récupérable (commandes non entièrement facturées, factures brouillon) et anomalies (facture validée sans TVA
    // alors que sa commande en porte) — explique pourquoi la TVA d'une commande n'apparaît pas encore dans la liste.
    const upstream = await tx`WITH y AS (SELECT * FROM (
        -- Reste de TVA de la commande : lignes non facturées, moins la TVA des factures validées de la commande saisies SANS lignes
        -- (sinon cette TVA figurerait à la fois « en amont » et « à récupérer »)
        SELECT 'po' AS kind, po.id, po.project_id AS pid, po.reference AS label, o.name AS org, pr.code AS project, po.currency,
          greatest(sum((l.quantity - coalesce((SELECT sum(il.quantity) FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
            WHERE il.po_line_id = l.id AND i.status = 'validee' AND i.kind = 'facture'), 0)) * l.unit_price * l.tax_pct / 100)
            - coalesce((SELECT sum(CASE WHEN i.kind = 'avoir' THEN -i.tax_amount ELSE i.tax_amount END) FROM invoices i
                WHERE i.po_id = po.id AND i.status = 'validee'
                  AND NOT EXISTS (SELECT 1 FROM invoice_lines il WHERE il.invoice_id = i.id AND il.po_line_id IS NOT NULL)), 0), 0)::numeric(18,2) AS tax
        FROM purchase_orders po JOIN po_lines l ON l.po_id = po.id JOIN organizations o ON o.id = po.supplier_org_id JOIN projects p ON p.id = po.project_id
          JOIN projects pr ON pr.id = po.project_id
        WHERE po.status IN ('approuvee','envoyee','recue_partielle','recue') AND l.tax_pct > 0 AND ${scope}
        GROUP BY po.id, po.reference, o.name, pr.code, po.currency
        UNION ALL
        SELECT 'draft', i.id, i.project_id, i.number, o.name, p.code, i.currency, i.tax_amount FROM invoices i JOIN organizations o ON o.id = i.org_id JOIN projects p ON p.id = i.project_id
        WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status = 'brouillon' AND i.tax_amount > 0 AND ${scope}
        UNION ALL
        SELECT 'notax', i.id, i.project_id, i.number, o.name, p.code, i.currency,
          (SELECT sum(l.quantity * l.unit_price * l.tax_pct / 100) FROM po_lines l WHERE l.po_id = i.po_id)::numeric(18,2)
        FROM invoices i JOIN organizations o ON o.id = i.org_id JOIN projects p ON p.id = i.project_id
        WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status = 'validee' AND i.tax_amount = 0 AND i.po_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM po_lines l WHERE l.po_id = i.po_id AND l.tax_pct > 0) AND ${scope}
        UNION ALL
        SELECT 'expense', e.id, e.project_id, e.label, coalesce(hp.full_name, u.full_name), p.code, e.currency, e.tax_amount
        FROM expenses e JOIN projects p ON p.id = e.project_id LEFT JOIN hr_people hp ON hp.id = e.person_id LEFT JOIN users u ON u.id = e.employee_id
        WHERE e.status = 'soumise' AND e.tax_amount > 0 AND ${scope}
      ) x WHERE tax > 0)
      -- 10 lignes au plus par catégorie (une catégorie nombreuse n'en masque plus une autre) ; total par catégorie affiché si tronqué
      -- Classement en montants convertis (taux enregistrés) : jamais de comparaison de montants bruts entre devises ;
      -- devise sans taux : après, regroupée par devise
      SELECT * FROM (SELECT y.*, row_number() OVER (PARTITION BY kind ORDER BY tax * (${refJson}::jsonb ->> currency)::numeric DESC NULLS LAST, currency, tax DESC, id) AS rn,
          count(*) OVER (PARTITION BY kind)::int AS n_kind FROM y) z
      WHERE rn <= 10 ORDER BY CASE kind WHEN 'po' THEN 1 WHEN 'notax' THEN 2 WHEN 'draft' THEN 3 ELSE 4 END, rn`;
    return { rows, monthly, periods, upstream };
  });

  const rows = data.rows.map((r) => ({ status: String(r.status), currency: String(r.currency), n: Number(r.n), amount: Number(r.amount), late: Number(r.late),
    lateAmount: Number(r.late_amount), rec12: Number(r.rec12), rec12N: Number(r.rec12_n), prevN: Number(r.prev_n), prevAmount: Number(r.prev_amount) }));
  const { currency: ccy, others } = mainCurrency(rows.map((r) => ({ currency: r.currency, amount: r.amount })), ccyRef);
  const money = (v: number, c = ccy ?? "EUR") => fmt.number(v, { style: "currency", currency: c, maximumFractionDigits: 0 });
  const inCcy = rows.filter((r) => r.currency === ccy);
  const sum = (pick: (r: (typeof rows)[number]) => number, status?: string) => inCcy.filter((r) => !status || r.status === status).reduce((a, r) => a + pick(r), 0);
  const toRecover = sum((r) => r.amount, "a_recuperer"), toRecoverN = sum((r) => r.n, "a_recuperer");
  const declared = sum((r) => r.amount, "declaree"), declaredN = sum((r) => r.n, "declaree");
  const rec12 = sum((r) => r.rec12), rec12N = sum((r) => r.rec12N);
  // Nombres et montants sur la même devise (le nombre ne compte plus des pièces d'autres devises)
  const lateN = sum((r) => r.late), lateAmount = sum((r) => r.lateAmount);
  const lateToDeclareN = rows.filter((r) => r.status === "a_recuperer").reduce((a, r) => a + r.late, 0);
  const recoveredAll = sum((r) => r.amount, "recuperee"), lost = sum((r) => r.amount, "non_recuperable");
  const closedBase = toRecover + declared + recoveredAll;
  const prevN = sum((r) => r.prevN), prevAmount = sum((r) => r.prevAmount);
  const othersNote = others.length ? ` · ${t("vatDash.others", { list: others.join(", ") })}` : "";
  const monthLabel = (m: string) => fmt.dateTime(new Date(`${m}-15T12:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" });

  // Périodes déclarées depuis plus de 3 mois avec des factures non remboursées
  const limit = lastMonths(today, DECLARED_WAIT_MONTHS + 1)[0]!;
  const stale = data.periods.filter((p) => Number(p.waiting) > 0 && String(p.period) < limit);

  type Focus = { key: string; kind: "vat" | "action"; title: string; sub: string; href: string; cta: string };
  const focus: Focus[] = [];
  if (lateToDeclareN > 0) focus.push({ key: "late", kind: "vat", title: t("vatDash.f.late", { n: lateToDeclareN }), sub: t("vatDash.f.lateSub"), href: `${base}&status=a_recuperer`, cta: t("vatDash.cta.declare") });
  if (prevN > 0) focus.push({ key: "prev", kind: "action", title: t("vatDash.f.prev", { month: monthLabel(prevMonth) }), sub: t("vatDash.f.prevSub", { n: prevN, amount: money(prevAmount) }), href: `${base}&status=a_recuperer`, cta: t("vatDash.cta.prepare") });
  for (const p of stale.slice(0, 3)) focus.push({ key: `p-${p.period}-${p.currency}`, kind: "vat", title: t("vatDash.f.stale", { period: String(p.period) }),
    sub: t("vatDash.f.staleSub", { n: Number(p.waiting), amount: money(Number(p.declared) - Number(p.recovered), String(p.currency)) }), href: `${base}&status=declaree&period=${p.period}`, cta: t("vatDash.cta.follow") });

  const points = months.map((m) => {
    const v = data.monthly.filter((x) => x.month === m && x.currency === ccy).reduce((a, x) => a + Number(x.amount), 0);
    return { key: m, label: fmt.dateTime(new Date(`${m}-15T12:00:00Z`), { month: "short", timeZone: "UTC" }), value: v, title: `${monthLabel(m)} : ${money(v)}` };
  });

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("vatDash.toRecover")} value={ccy ? money(toRecover) : "—"} href={`${base}&status=a_recuperer`}
          sub={`${t("vatDash.invoices", { n: toRecoverN })}${othersNote}`}
          trend={lateN > 0 ? { text: t("vatDash.late", { n: lateN, amount: money(lateAmount) }), tone: "danger" } : null} />
        <StatTile label={t("vatDash.declared")} value={ccy ? money(declared) : "—"} href={`${base}&status=declaree`}
          sub={t("vatDash.invoices", { n: declaredN })}
          trend={stale.length ? { text: t("vatDash.stalePeriods", { n: stale.length }), tone: "warn" } : null} />
        <StatTile label={t("vatDash.recovered12")} value={ccy ? money(rec12) : "—"} href={`${base}&status=recuperee`}
          sub={t("vatDash.invoices", { n: rec12N })} />
        <StatTile label={t("vatDash.share")} value={closedBase > 0 ? `${Math.round((recoveredAll / closedBase) * 100)} %` : "—"}
          sub={lost > 0 ? t("vatDash.lost", { amount: money(lost) }) : t("vatDash.shareSub")}>
          {closedBase > 0 ? <Ring value={recoveredAll} max={closedBase} label={t("vatDash.shareRing", { pct: Math.round((recoveredAll / closedBase) * 100) })} /> : null}
        </StatTile>
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="tva-a-faire" title={t("vatDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{rows.length ? t("vatDash.allClear") : t("vatDash.empty")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.slice(0, 5).map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
        </Panel>
        <Panel id="tva-periodes" title={t("vatDash.recoveredChart")} className="lg:col-span-2">
          {ccy ? <MiniBars points={points} label={t("vatDash.recoveredChartLabel", { currency: ccy })} /> : <p className="text-sm text-muted">{t("vatDash.empty")}</p>}
          <h3 className="mb-2 mt-4 text-xs font-medium text-muted">{t("vatDash.byPeriod")}</h3>
          {data.periods.length === 0 ? <p className="text-sm text-muted">{t("vatDash.noPeriod")}</p> : (
            <ul className="space-y-2 text-xs">
              {data.periods.slice(0, 6).map((p) => {
                const dec = Number(p.declared), rec = Number(p.recovered);
                const w = dec > 0 ? Math.round((rec / dec) * 100) : 0;
                return (
                  <li key={`${p.period}-${p.currency}`}>
                    <a href={`${base}&status=all&period=${p.period}`} className="mb-0.5 flex justify-between gap-2 hover:underline">
                      <span>{String(p.period)} · {t("vatDash.invoices", { n: Number(p.n) })}</span>
                      <span className="whitespace-nowrap text-muted">{money(rec, String(p.currency))} / {money(dec, String(p.currency))}</span>
                    </a>
                    <div className="h-2.5 rounded-r bg-surface-2" title={t("vatDash.periodBar", { pct: w })}><div className="h-2.5 rounded-r bg-ok" style={{ width: `${w}%` }} /></div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
      {data.upstream.length > 0 && (
        <Panel id="tva-amont" title={t("vatDash.upstream")} className="mb-6">
          <p className="mb-2 text-xs text-muted">{t("vatDash.upstreamHint")}</p>
          {[...new Map(data.upstream.filter((u) => Number(u.n_kind) > 10).map((u) => [String(u.kind), Number(u.n_kind)])).entries()].map(([k, n]) => (
            <p key={k} role="status" className="mb-2 text-xs text-warn">{t("vatDash.upstreamMore", { kind: t(`vatDash.upKind.${k}`), shown: 10, n })}</p>))}
          <ul className="divide-y divide-border text-sm">
            {data.upstream.map((u) => (
              <li key={`${u.kind}-${u.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0">
                  <a href={u.kind === "po" ? `/purchases/orders/${u.id}` : u.kind === "expense" ? `/finance/expenses/${u.id}` : `/finance/invoices/${u.id}`} className="font-medium text-accent hover:underline">{String(u.label)}</a>
                  <span className="text-muted"> · {String(u.org)} · {String(u.project)}</span>
                  <span className="block text-xs text-muted">{t(`vatDash.up.${u.kind}`)}</span>
                </span>
                <span className={u.kind === "notax" ? "whitespace-nowrap font-medium text-warn" : "whitespace-nowrap font-medium"}>{money(Number(u.tax), String(u.currency))}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}
