import Link from "next/link";
import { currencyRef } from "@/lib/queries/currency-ref";
import { getFormatter, getTranslations } from "next-intl/server";
import { Chip, FocusItem, MiniBars, Panel, StatTile, type FocusKind } from "@/components/today/dashboard";
import { can } from "@/lib/auth/permissions";
import type { Role } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { addDays, lastMonths, mainCurrency, monthBounds, trendPct } from "@/lib/domain/today";
import { cn } from "@/lib/utils";
import { serverToday } from "@/lib/time/server";

/** Délai (jours) après l'envoi d'une commande sans aucune réception avant de proposer une relance fournisseur. */
const REMIND_AFTER_DAYS = 14;
/** Une commande envoyée sans réception complète depuis plus de 30 jours est signalée comme « en attente longue ». */
const LONG_WAIT_DAYS = 30;
/** Une seule teinte (accent), du plus clair (demande) au plus foncé (facturée). */
const FLOW_RAMP = ["bg-accent/30", "bg-accent/45", "bg-accent/60", "bg-accent/80", "bg-accent"];

type PO = { id: string; reference: string; status: string; project_id: string; code: string; supplier: string; supplier_id: string; currency: string;
  day: string; amount: number; received: number; any_received: boolean; invoiced: number | null };

/**
 * Achats — tableau de bord (2026-12-08) : engagé du mois, commandes à approuver, en attente de livraison, facturé > commandé,
 * « À faire maintenant », principaux fournisseurs (12 mois) et flux demande → facturée. Données réelles ; jamais d'addition entre devises.
 */
/** scope : périmètre global (entité, pays, projet de la commande). */
export async function PurchasesDashboard({ role, scope = {} }: { role: Role; scope?: { entity?: string | null; country?: string | null; project?: string | null } }) {
  const ccyRef = await currencyRef(scope.entity ?? null);
  const t = await getTranslations();
  const fmt = await getFormatter();
  const today = await serverToday();
  const mb = monthBounds(today);
  const months = lastMonths(today, 6);
  const yearAgo = addDays(today, -365);
  const showInvoices = can(role, "finance.project");
  const canApprove = can(role, "purchases.approve");

  const { rows: pos, gaps } = await dbAsCurrentUser(async (tx) => {
    const inScope = tx`${scope.entity ? tx`p.legal_entity_id = ${scope.entity}` : tx`true`} AND ${scope.country ? tx`p.country = ${scope.country}` : tx`true`}
      AND ${scope.project ? tx`p.id = ${scope.project}` : tx`true`}`;
    // CTE matérialisées : commandes et lignes filtrées/agrégées d'abord, puis jointures (contrôle RLS évalué une fois par ligne)
    const rows = await tx`
      WITH po AS MATERIALIZED (
        SELECT id, reference, status, project_id, supplier_org_id, currency, coalesce(ordered_on, approved_at::date, created_at::date) AS day
        FROM purchase_orders WHERE status <> 'annulee' AND (status IN ('demande','approuvee','envoyee','recue_partielle')
          OR coalesce(ordered_on, approved_at::date, created_at::date) >= ${yearAgo}::date)),
      l AS MATERIALIZED (
        SELECT po_id, sum(quantity * unit_price) AS amount, sum(received_qty * unit_price) AS received, bool_or(received_qty > 0) AS any_received
        FROM po_lines WHERE po_id IN (SELECT id FROM po) GROUP BY po_id)
      ${showInvoices ? tx`, inv AS MATERIALIZED (
        SELECT coalesce(i.po_id, c.po_id) AS po_id, sum(CASE WHEN i.kind = 'facture' THEN i.amount_ht ELSE -i.amount_ht END) AS invoiced
        FROM invoices i LEFT JOIN invoices c ON c.id = i.credited_invoice_id
        WHERE i.direction = 'fournisseur' AND i.status = 'validee' AND coalesce(i.po_id, c.po_id) IN (SELECT id FROM po) GROUP BY 1)` : tx``}
      SELECT po.id, po.reference, po.status, po.project_id, p.code, o.name AS supplier, o.id AS supplier_id, po.currency, po.day::text AS day,
        coalesce(l.amount, 0)::float8 AS amount, coalesce(l.received, 0)::float8 AS received, coalesce(l.any_received, false) AS any_received,
        ${showInvoices ? tx`inv.invoiced::float8` : tx`NULL::float8`} AS invoiced
      FROM po JOIN projects p ON p.id = po.project_id JOIN organizations o ON o.id = po.supplier_org_id
        LEFT JOIN l ON l.po_id = po.id ${showInvoices ? tx`LEFT JOIN inv ON inv.po_id = po.id` : tx``}
      WHERE ${inScope}
      ORDER BY po.day LIMIT 2000`;
    // Contrôle à trois voies (2026-12-11) : commandes dont au moins une ligne est facturée au-delà du reçu / commandé, à un autre prix ou sous une autre référence
    const gaps = showInvoices ? await tx`
      WITH il AS MATERIALIZED (
        SELECT il.po_line_id, sum(CASE WHEN i.kind = 'avoir' THEN -il.quantity ELSE il.quantity END) AS q,
          bool_or(round(il.unit_price * (1 - il.discount_pct / 100), 4) <> round(pl.unit_price, 4)) AS price_gap,
          bool_or(pl.reference IS NOT NULL AND il.reference IS NOT NULL
            AND regexp_replace(upper(il.reference), '[^A-Z0-9]', '', 'g') <> regexp_replace(upper(pl.reference), '[^A-Z0-9]', '', 'g')) AS ref_gap
        FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id JOIN po_lines pl ON pl.id = il.po_line_id
        WHERE i.status = 'validee' AND i.direction = 'fournisseur' GROUP BY il.po_line_id)
      SELECT po.id, po.reference, o.name AS supplier, count(*)::int AS n
      FROM po_lines pl JOIN il ON il.po_line_id = pl.id JOIN purchase_orders po ON po.id = pl.po_id JOIN organizations o ON o.id = po.supplier_org_id
        JOIN projects p ON p.id = po.project_id
      WHERE po.status <> 'annulee' AND ${inScope} AND (il.q > pl.received_qty OR il.q > pl.quantity OR il.price_gap OR il.ref_gap)
      GROUP BY po.id, po.reference, o.name ORDER BY po.reference LIMIT 20` : [];
    return { rows: rows.map((r) => ({ ...r, amount: Number(r.amount), received: Number(r.received), invoiced: r.invoiced === null ? null : Number(r.invoiced) })) as unknown as PO[],
      gaps: gaps.map((g) => ({ id: String(g.id), reference: String(g.reference), supplier: String(g.supplier), n: Number(g.n) })) };
  });

  const money = (amount: number, currency: string) => fmt.number(amount, { style: "currency", currency, maximumFractionDigits: 0 });
  const compact = (amount: number, currency: string) => fmt.number(amount, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 });
  const monthName = (ym: string, style: "long" | "short") => fmt.dateTime(new Date(`${ym}-15T12:00:00Z`), { month: style, timeZone: "UTC" });
  const age = (iso: string) => Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`)) / 86_400_000));

  // Engagé = commandes approuvées ou au-delà (hors demandes et annulées), à la date de commande
  const committed = pos.filter((p) => p.status !== "demande");
  const engagedMain = mainCurrency(committed.filter((p) => p.day >= mb.sixStart).map((p) => ({ currency: p.currency, amount: p.amount })), ccyRef);
  const cur = engagedMain.currency;
  const engagedOf = (m: string) => committed.filter((p) => p.currency === cur && p.day.slice(0, 7) === m).reduce((s, p) => s + p.amount, 0);
  const curMonth = months[months.length - 1]!;
  const engagedNow = engagedOf(curMonth);
  const engagedPrevToDate = committed.filter((p) => p.currency === cur && p.day >= mb.prevStart && p.day <= mb.prevSameDay).reduce((s, p) => s + p.amount, 0);
  const engagedTrend = trendPct(engagedNow, engagedPrevToDate);

  const toApprove = pos.filter((p) => p.status === "demande");
  const waiting = pos.filter((p) => p.status === "envoyee" || p.status === "recue_partielle");
  const longWait = waiting.filter((p) => age(p.day) > LONG_WAIT_DAYS);
  const overBilled = showInvoices ? pos.filter((p) => p.invoiced !== null && p.invoiced > p.amount + 0.005) : [];

  // À faire maintenant : approuver, vérifier une facture au-delà de la commande, relancer, réceptionner
  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const poHref = (p: PO) => `/purchases/orders/${p.id}`;
  const candidates: Focus[] = [
    ...(canApprove ? toApprove.map((p) => ({ key: `a-${p.id}`, kind: "po" as const, title: `${p.reference} · ${p.supplier}`, href: poHref(p), cta: t("purchasesDash.cta.approve"),
      sub: `${p.code} · ${money(p.amount, p.currency)} · ${t("purchasesDash.since", { days: age(p.day) })}` })) : []),
    ...overBilled.map((p) => ({ key: `o-${p.id}`, kind: "risk" as const, title: `${p.reference} · ${p.supplier}`, href: "/finance?view=fournisseurs", cta: t("purchasesDash.cta.reconcile"),
      sub: t("purchasesDash.overBilledLine", { invoiced: money(p.invoiced ?? 0, p.currency), ordered: money(p.amount, p.currency) }) })),
    ...pos.filter((p) => p.status === "envoyee" && !p.any_received && age(p.day) > REMIND_AFTER_DAYS).map((p) => ({ key: `r-${p.id}`, kind: "milestone" as const,
      title: `${p.reference} · ${p.supplier}`, href: poHref(p), cta: t("purchasesDash.cta.remind"), sub: `${p.code} · ${t("purchasesDash.sentNoReceipt", { days: age(p.day) })}` })),
    ...pos.filter((p) => p.status === "recue_partielle").map((p) => ({ key: `c-${p.id}`, kind: "action" as const, title: `${p.reference} · ${p.supplier}`, href: poHref(p),
      cta: t("purchasesDash.cta.receive"), sub: `${p.code} · ${t("purchasesDash.partial", { pct: p.amount > 0 ? Math.round((p.received / p.amount) * 100) : 0 })}` })),
  ];
  const focus = candidates.slice(0, 5);

  // Principaux fournisseurs (12 mois, engagé, devise principale)
  const year = committed.filter((p) => p.day >= yearAgo);
  const yearMain = mainCurrency(year.map((p) => ({ currency: p.currency, amount: p.amount })), ccyRef);
  const bySupplier = new Map<string, { name: string; amount: number; n: number }>();
  for (const p of year.filter((x) => x.currency === yearMain.currency)) {
    const s = bySupplier.get(p.supplier_id) ?? { name: p.supplier, amount: 0, n: 0 };
    s.amount += p.amount; s.n += 1; bySupplier.set(p.supplier_id, s);
  }
  const top = [...bySupplier.values()].sort((a, b) => b.amount - a.amount).slice(0, 5);
  const topMax = Math.max(...top.map((s) => s.amount), 0);

  // Flux sur 12 mois (statut courant de chaque commande) ; « facturées » = au moins une facture validée (droits finance)
  const flowBase = pos.filter((p) => p.day >= yearAgo || p.status === "demande");
  const flow = [
    { key: "demande", n: flowBase.filter((p) => p.status === "demande").length },
    { key: "approuvee", n: flowBase.filter((p) => p.status === "approuvee").length },
    { key: "envoyee", n: flowBase.filter((p) => p.status === "envoyee").length },
    { key: "recue", n: flowBase.filter((p) => p.status === "recue_partielle" || p.status === "recue").length },
    ...(showInvoices ? [{ key: "facturee", n: flowBase.filter((p) => (p.invoiced ?? 0) > 0).length }] : []),
  ];
  const flowMax = Math.max(...flow.map((f) => f.n), 0);
  const flowLabel = (k: string) => k === "facturee" ? t("purchasesDash.flow.invoiced") : k === "recue" ? t("purchasesDash.flow.received") : t(`enums.poStatus.${k}`);

  return (
    <>
      <div className={cn("mb-4 grid gap-3 sm:grid-cols-2", showInvoices ? "xl:grid-cols-4" : "xl:grid-cols-3")}>
        <StatTile label={t("purchasesDash.engaged", { month: monthName(curMonth, "long") })} href="/purchases?view=commandes"
          value={cur ? compact(engagedNow, cur) : "—"}
          sub={cur ? (engagedMain.others.length ? t("purchasesDash.otherCurrencies", { list: engagedMain.others.join(", ") }) : t("purchasesDash.engagedSub")) : t("purchasesDash.noOrders")}
          trend={engagedTrend === null ? null : { text: t("purchasesDash.vsLastMonth", { pct: engagedTrend > 0 ? `+${engagedTrend}` : String(engagedTrend) }), tone: "neutral" }}>
          {cur && <MiniBars label={t("purchasesDash.engagedChart", { currency: cur })}
            points={months.map((m) => ({ key: m, label: monthName(m, "short"), value: engagedOf(m), title: `${monthName(m, "long")} : ${money(engagedOf(m), cur)}` }))} />}
        </StatTile>
        <StatTile label={t("purchasesDash.toApprove")} value={String(toApprove.length)} href="/purchases?view=commandes&status=demande"
          sub={toApprove.length > 0 ? t("purchasesDash.oldest", { days: Math.max(...toApprove.map((p) => age(p.day))) }) : t("purchasesDash.none")} />
        <StatTile label={t("purchasesDash.waiting")} value={String(waiting.length)} href="/purchases?view=commandes&status=envoyee"
          sub={t("purchasesDash.waitingSub", { n: longWait.length, days: LONG_WAIT_DAYS })}
          trend={longWait.length > 0 ? { text: t("purchasesDash.toChase"), tone: "warn" } : null} />
        {showInvoices && (
          <StatTile label={t("purchasesDash.overBilled")} value={String(overBilled.length)} href="/finance?view=fournisseurs"
            sub={overBilled.length > 0 ? t("purchasesDash.overBilledSub") : t("purchasesDash.overBilledNone")}
            trend={overBilled.length > 0 ? { text: t("purchasesDash.toCheck"), tone: "danger" } : null} />
        )}
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel id="achats-focus" title={t("purchasesDash.focus")} className="lg:col-span-3" link={{ href: "/purchases?view=commandes", label: t("common.seeAll") }}>
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("purchasesDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">
              {focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}
            </ol>
          )}
          {candidates.length > focus.length && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Chip href="/purchases?view=commandes" label={t("purchasesDash.more")} count={candidates.length - focus.length} tone="neutral" />
            </div>
          )}
        </Panel>

        <Panel id="achats-fournisseurs" title={t("purchasesDash.topSuppliers")} className="lg:col-span-2" link={{ href: "/purchases?view=fournisseurs", label: t("common.seeAll") }}>
          {top.length === 0 || !yearMain.currency ? <p className="text-sm text-muted">{t("purchasesDash.noOrders")}</p> : <>
            <ul className="space-y-2" aria-label={t("purchasesDash.topChart", { currency: yearMain.currency })}>
              {top.map((s) => (
                <li key={s.name} className="text-sm" title={`${s.name} : ${money(s.amount, yearMain.currency!)} (${s.n})`}>
                  <div className="flex justify-between gap-2"><span className="min-w-0 truncate text-fg">{s.name}</span>
                    <span className="shrink-0 tabular-nums text-fg">{compact(s.amount, yearMain.currency!)}</span></div>
                  <span className="mt-1 block h-2.5 rounded-r bg-surface-2">
                    <span className="block h-2.5 rounded-r bg-accent" style={{ width: `${topMax > 0 ? Math.max(3, (s.amount / topMax) * 100) : 0}%` }} />
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted">{t("purchasesDash.topSub")}{yearMain.others.length ? ` · ${t("purchasesDash.otherCurrencies", { list: yearMain.others.join(", ") })}` : ""}</p>
          </>}
        </Panel>
      </div>

      {showInvoices && (
        <Panel id="achats-controle" title={t("threeWay.dashTitle")} className="mb-4">
          {gaps.length === 0 ? <p className="text-sm text-muted">{t("threeWay.dashNone")}</p> : (
            <ul className="divide-y divide-border text-sm">
              {gaps.map((g) => (
                <li key={g.id} className="flex items-center gap-2 py-1.5">
                  <Link href={`/purchases/orders/${g.id}#commande-controle`} className="font-mono text-fg hover:underline">{g.reference}</Link>
                  <span className="min-w-0 truncate text-muted">{g.supplier}</span>
                  <span className="ml-auto shrink-0 rounded-full bg-danger/10 px-2 text-xs font-semibold text-danger">{t("threeWay.dashLines", { n: g.n })}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      <Panel id="achats-flux" title={t("purchasesDash.flowTitle")} link={{ href: "/purchases?view=commandes", label: t("common.seeAll") }}>
        <ol className="grid gap-2 sm:grid-cols-5" aria-label={t("purchasesDash.flowChart")}>
          {flow.map((f, i) => (
            <li key={f.key} className="min-w-0 rounded-xl border border-border p-3" title={`${flowLabel(f.key)} : ${f.n}`}>
              <p className="truncate text-xs font-semibold uppercase tracking-wide text-muted">{i + 1}. {flowLabel(f.key)}</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-fg">{f.n}</p>
              <span className="mt-2 block h-2 rounded-r bg-surface-2">
                {f.n > 0 && <span className={cn("block h-2 rounded-r", FLOW_RAMP[i])} style={{ width: `${flowMax > 0 ? Math.max(4, (f.n / flowMax) * 100) : 0}%` }} />}
              </span>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-xs text-muted">{t(showInvoices ? "purchasesDash.flowSub" : "purchasesDash.flowSubNoFinance")}
          {showInvoices && <> <Link href="/finance?view=fournisseurs" className="text-accent underline">{t("purchases.kpi.invoicesLink")}</Link></>}</p>
      </Panel>
    </>
  );
}
