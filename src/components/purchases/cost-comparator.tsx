"use client";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { updateQuoteCostAction } from "@/lib/actions/business";
import { TCO_YEARS, lifecycleCost, parseAmount, rankCosts } from "@/lib/domain/cost-compare";
import { landedGaps } from "@/lib/domain/tender";
import { cn } from "@/lib/utils";

export interface ComparatorQuote {
  id: string; supplier: string; currency: string; rate: number | null;
  /** Calculé depuis les lignes du devis (hors options) et options proposées. */
  linesAcquisition: number; optionsProposed: number;
  acquisition: number | null; transport: number; options: number; customs: number; insurance: number; destination: number;
  leadTime: number | null; warranty: number | null; incoterm: string | null; transportIncluded: boolean; trainingIncluded: boolean; customsIncluded: boolean;
  /** Technique (2026-12-11) : marques/modèles et références des lignes, conformité déclarée, performances */
  brandModels: string[]; references: string[]; conformity: string | null; conformityNotes: string | null; performance: string | null;
  /** Commerciale : remise moyenne pondérée (%), quantité totale et nombre de lignes, accessoires (montant net) */
  discountPct: number | null; quantity: number; lineCount: number; accessories: number; paymentTerms: string | null;
  /** Cycle de vie */
  afterSales: string | null; consumablesAnnual: number | null; maintenanceAnnual: number | null;
}

type Field = "acquisition_amount" | "transport_amount" | "customs_amount" | "options_amount" | "insurance_amount" | "destination_amount";

/**
 * Comparateur type tableur : une colonne par fournisseur ; acquisition, transport et options modifiables directement.
 * Les totaux, la contre-valeur et les écarts au moins-disant sont recalculés à chaque frappe ; l'enregistrement se fait en quittant la cellule.
 */
export function CostComparator({ quotes, target, canEdit }: { quotes: ComparatorQuote[]; target: string; canEdit: boolean }) {
  const t = useTranslations();
  const fmt = useFormatter();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, number | null>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const key = (id: string, f: Field) => `${id}:${f}`;

  const value = (q: ComparatorQuote, f: Field): number => {
    const k = key(q.id, f);
    if (k in draft) { const v = parseAmount(draft[k]!); if (v !== null) return v; }
    const base: Record<Field, number | null> = { acquisition_amount: q.acquisition, transport_amount: q.transport, customs_amount: q.customs, options_amount: q.options, insurance_amount: q.insurance, destination_amount: q.destination };
    const s = k in saved ? saved[k] : base[f];
    return f === "acquisition_amount" && (s === null || s === undefined) ? q.linesAcquisition : Number(s ?? 0);
  };
  const isOverride = (q: ComparatorQuote) => {
    const k = key(q.id, "acquisition_amount");
    return k in saved ? saved[k] !== null : q.acquisition !== null;
  };

  const results = useMemo(() => rankCosts(quotes.map((q) => ({
    id: q.id, rate: q.rate,
    acquisition: value(q, "acquisition_amount"), transport: value(q, "transport_amount"), customs: value(q, "customs_amount"), options: value(q, "options_amount"),
    insurance: value(q, "insurance_amount"), destination: value(q, "destination_amount"),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- value() dépend de draft/saved
  }))), [quotes, draft, saved]);
  const res = (id: string) => results.find((r) => r.id === id)!;
  const tco = quotes.map((q) => ({ id: q.id, l: lifecycleCost({ converted: res(q.id).converted, rate: q.rate, warrantyMonths: q.warranty, consumablesAnnual: q.consumablesAnnual, maintenanceAnnual: q.maintenanceAnnual }) }));
  const tcoBest = Math.min(...tco.filter((x) => x.l && x.l.total > 0).map((x) => x.l!.total));
  const tcoOf = (id: string) => tco.find((x) => x.id === id)!.l;

  const commit = (q: ComparatorQuote, f: Field, raw: string | null) => {
    const k = key(q.id, f);
    if (raw !== null && parseAmount(raw) === null) { setErrors((e) => ({ ...e, [k]: t("purchases.compare.invalid") })); return; }
    start(async () => {
      const r = await updateQuoteCostAction(q.id, f, raw);
      if (r?.error) { setErrors((e) => ({ ...e, [k]: t(r.error!) })); return; }
      setErrors((e) => { const n = { ...e }; delete n[k]; return n; });
      setSaved((s) => ({ ...s, [k]: raw === null ? null : parseAmount(raw) }));
      setDraft((d) => { const n = { ...d }; delete n[k]; return n; });
    });
  };

  const num = (v: number, ccy?: string) => ccy ? fmt.number(v, { style: "currency", currency: ccy, maximumFractionDigits: 2 }) : fmt.number(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const cell = (q: ComparatorQuote, f: Field) => {
    const k = key(q.id, f);
    const shown = k in draft ? draft[k]! : String(value(q, f).toFixed(2)).replace(".", ",");
    if (!canEdit) return <span className="tabular-nums">{num(value(q, f))}</span>;
    return (
      <div>
        <input inputMode="decimal" aria-label={`${t(`purchases.compare.rows.${f}`)} · ${q.supplier}`} value={shown} disabled={pending && k in draft}
          onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
          onBlur={() => { if (k in draft) commit(q, f, draft[k]!); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setDraft((d) => { const n = { ...d }; delete n[k]; return n; }); }}
          className={cn("h-8 w-full min-w-28 rounded border bg-surface px-2 text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-accent",
            errors[k] ? "border-danger" : "border-border")} />
        {errors[k] && <p role="alert" className="mt-0.5 text-xs text-danger">{errors[k]}</p>}
      </div>
    );
  };

  const section = (k: "technique" | "commerciale" | "logistique" | "cycle") => (
    <tr className="bg-surface-2">
      <th scope="colgroup" colSpan={quotes.length + 1} className="px-3 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-muted">{t(`purchases.compare.dim.${k}`)}</th>
    </tr>
  );
  const info = (k: string, render: (q: ComparatorQuote) => ReactNode) => (
    <tr>
      <th scope="row" className="px-3 py-2 text-left font-normal">{t(`purchases.compare.dim.${k}`)}</th>
      {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right align-top text-sm">{render(q)}</td>)}
    </tr>
  );

  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface" tabIndex={0} aria-label={t("purchases.compare.title")}>
      <table className="w-full min-w-[640px] text-sm">
        <thead className="sticky top-0 bg-surface-2 text-left text-xs text-muted">
          <tr>
            <th scope="col" className="w-56 px-3 py-2 font-medium">{t("purchases.compare.item")}</th>
            {quotes.map((q) => (
              <th key={q.id} scope="col" className="px-3 py-2 text-right font-medium text-fg">
                {q.supplier}<span className="block font-normal text-muted">{q.currency}{res(q.id).best ? ` · ${t("purchases.compare.best")}` : ""}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {section("technique")}
          {info("brand", (q) => q.brandModels.join(" · ") || "—")}
          {info("references", (q) => q.references.join(", ") || "—")}
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.dim.conformity")}</th>
            {quotes.map((q) => (
              <td key={q.id} className="px-3 py-2 text-right align-top">
                {q.conformity ? <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", q.conformity === "conforme" ? "bg-ok/10 text-ok" : q.conformity === "partiel" ? "bg-warn/10 text-warn" : "bg-danger/10 text-danger")}>
                  {t(`enums.quoteConformity.${q.conformity}`)}</span> : <span className="text-xs text-muted">{t("purchases.compare.dim.notAssessed")}</span>}
                {q.conformityNotes && <span className="mt-0.5 block text-xs text-muted">{q.conformityNotes}</span>}
              </td>
            ))}
          </tr>
          {info("performance", (q) => q.performance ?? "—")}

          {section("commerciale")}
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.rows.acquisition_amount")}
              <span className="block text-xs text-muted">{t("purchases.compare.acquisitionHint")}</span></th>
            {quotes.map((q) => (
              <td key={q.id} className="px-3 py-2 text-right align-top">{cell(q, "acquisition_amount")}
                <span className="mt-0.5 block text-xs text-muted">{t("purchases.compare.fromLines", { amount: num(q.linesAcquisition) })}
                  {canEdit && isOverride(q) && <> · <button type="button" className="text-accent underline" onClick={() => commit(q, "acquisition_amount", null)}>{t("purchases.compare.reset")}</button></>}</span>
              </td>
            ))}
          </tr>
          {info("discount", (q) => (q.discountPct === null ? "—" : `${fmt.number(q.discountPct, { maximumFractionDigits: 1 })} %`))}
          {info("quantity", (q) => t("purchases.compare.dim.quantityValue", { q: fmt.number(q.quantity, { maximumFractionDigits: 2 }), n: q.lineCount }))}
          {info("accessories", (q) => (q.accessories > 0 ? num(q.accessories, q.currency) : "—"))}
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.rows.options_amount")}</th>
            {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right align-top">{cell(q, "options_amount")}
              {q.optionsProposed > 0 && <span className="mt-0.5 block text-xs text-muted">{t("purchases.compare.optionsProposed", { amount: num(q.optionsProposed) })}</span>}</td>)}
          </tr>
          {info("payment", (q) => q.paymentTerms ?? "—")}

          {section("logistique")}
          {info("incoterm", (q) => q.incoterm ?? "—")}
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.rows.transport_amount")}</th>
            {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right align-top">{cell(q, "transport_amount")}
              {q.transportIncluded && <span className="mt-0.5 block text-xs text-muted">{t("purchases.compare.transportIncluded")}</span>}</td>)}
          </tr>
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.rows.customs_amount")}</th>
            {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right align-top">{cell(q, "customs_amount")}
              {q.customsIncluded && <span className="mt-0.5 block text-xs text-muted">{t("purchases.compare.customsIncluded")}</span>}</td>)}
          </tr>
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.rows.insurance_amount")}</th>
            {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right align-top">{cell(q, "insurance_amount")}</td>)}
          </tr>
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.rows.destination_amount")}</th>
            {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right align-top">{cell(q, "destination_amount")}</td>)}
          </tr>
          {info("leadTime", (q) => (q.leadTime === null ? "—" : t("purchases.compare.leadTime", { n: q.leadTime })))}
          <tr className="bg-surface-2/50 font-semibold">
            <th scope="row" className="px-3 py-2 text-left">{t("purchases.compare.total")}</th>
            {quotes.map((q) => {
              const gaps = landedGaps(q.incoterm, { transport: value(q, "transport_amount") || (q.transportIncluded ? 1 : 0), insurance: value(q, "insurance_amount"),
                customs: value(q, "customs_amount") || (q.customsIncluded ? 1 : 0), destination: value(q, "destination_amount") });
              return <td key={q.id} className="px-3 py-2 text-right tabular-nums" data-landed-gaps={gaps.join(",")}>{num(res(q.id).total, q.currency)}
                {gaps.length > 0 && <span className="mt-0.5 block text-xs font-normal text-warn">{t("purchases.compare.toComplete", { list: gaps.map((g) => t(`purchases.compare.landed.${g}`)).join(", ") })}</span>}</td>;
            })}
          </tr>
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.converted", { currency: target })}</th>
            {quotes.map((q) => {
              const r = res(q.id);
              return <td key={q.id} className={cn("px-3 py-2 text-right tabular-nums", r.best && "font-semibold text-ok")}>
                {r.converted === null ? <span className="text-xs text-warn">{t("purchases.compare.noRate", { from: q.currency, to: target })}</span> : num(r.converted, target)}</td>;
            })}
          </tr>
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.gap")}</th>
            {quotes.map((q) => {
              const r = res(q.id);
              return <td key={q.id} className={cn("px-3 py-2 text-right tabular-nums", r.gap && r.gap > 0 ? "text-danger" : "text-muted")}>
                {r.gap === null ? "—" : r.best ? t("purchases.compare.best") : <>+{num(r.gap, target)} <span className="text-xs">(+{fmt.number(r.gapPct ?? 0)} %)</span></>}</td>;
            })}
          </tr>

          {section("cycle")}
          {info("warranty", (q) => (q.warranty === null ? "—" : t("purchases.compare.warranty", { n: q.warranty })))}
          {info("afterSales", (q) => q.afterSales ?? "—")}
          {info("training", (q) => (q.trainingIncluded ? t("purchases.compare.dim.included") : t("purchases.compare.dim.notIncluded")))}
          {info("consumables", (q) => (q.consumablesAnnual === null ? t("purchases.compare.dim.unknown") : t("purchases.compare.dim.perYear", { amount: num(q.consumablesAnnual, q.currency) })))}
          {info("maintenance", (q) => (q.maintenanceAnnual === null ? t("purchases.compare.dim.unknown") : t("purchases.compare.dim.perYear", { amount: num(q.maintenanceAnnual, q.currency) })))}
          <tr className="bg-surface-2/50 font-semibold">
            <th scope="row" className="px-3 py-2 text-left">{t("purchases.compare.dim.tco", { years: TCO_YEARS, currency: target })}
              <span className="block text-xs font-normal text-muted">{t("purchases.compare.dim.tcoHint", { years: TCO_YEARS })}</span></th>
            {quotes.map((q) => {
              const l = tcoOf(q.id);
              const best = l !== null && l.total === tcoBest;
              return <td key={q.id} className={cn("px-3 py-2 text-right tabular-nums", best && "text-ok")}>
                {l === null ? <span className="text-xs font-normal text-warn">{t("purchases.compare.noRate", { from: q.currency, to: target })}</span> : <>
                  {num(l.total, target)}{best && <span className="block text-xs">{t("purchases.compare.dim.tcoBest")}</span>}
                  {l.incomplete && <span className="block text-xs font-normal text-warn">{t("purchases.compare.dim.tcoIncomplete")}</span>}</>}
              </td>;
            })}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
