"use client";
import { useMemo, useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { updateQuoteCostAction } from "@/lib/actions/business";
import { parseAmount, rankCosts } from "@/lib/domain/cost-compare";
import { cn } from "@/lib/utils";

export interface ComparatorQuote {
  id: string; supplier: string; currency: string; rate: number | null;
  /** Calculé depuis les lignes du devis (hors options) et options proposées. */
  linesAcquisition: number; optionsProposed: number;
  acquisition: number | null; transport: number; options: number;
  leadTime: number | null; warranty: number | null; incoterm: string | null; transportIncluded: boolean; trainingIncluded: boolean;
}

type Field = "acquisition_amount" | "transport_amount" | "options_amount";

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
    const s = k in saved ? saved[k] : f === "acquisition_amount" ? q.acquisition : f === "transport_amount" ? q.transport : q.options;
    return f === "acquisition_amount" && (s === null || s === undefined) ? q.linesAcquisition : Number(s ?? 0);
  };
  const isOverride = (q: ComparatorQuote) => {
    const k = key(q.id, "acquisition_amount");
    return k in saved ? saved[k] !== null : q.acquisition !== null;
  };

  const results = useMemo(() => rankCosts(quotes.map((q) => ({
    id: q.id, rate: q.rate,
    acquisition: value(q, "acquisition_amount"), transport: value(q, "transport_amount"), options: value(q, "options_amount"),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- value() dépend de draft/saved
  }))), [quotes, draft, saved]);
  const res = (id: string) => results.find((r) => r.id === id)!;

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
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.rows.transport_amount")}</th>
            {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right align-top">{cell(q, "transport_amount")}
              {q.transportIncluded && <span className="mt-0.5 block text-xs text-muted">{t("purchases.compare.transportIncluded")}</span>}</td>)}
          </tr>
          <tr>
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.rows.options_amount")}</th>
            {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right align-top">{cell(q, "options_amount")}
              {q.optionsProposed > 0 && <span className="mt-0.5 block text-xs text-muted">{t("purchases.compare.optionsProposed", { amount: num(q.optionsProposed) })}</span>}</td>)}
          </tr>
          <tr className="bg-surface-2/50 font-semibold">
            <th scope="row" className="px-3 py-2 text-left">{t("purchases.compare.total")}</th>
            {quotes.map((q) => <td key={q.id} className="px-3 py-2 text-right tabular-nums">{num(res(q.id).total, q.currency)}</td>)}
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
          <tr className="text-xs text-muted">
            <th scope="row" className="px-3 py-2 text-left font-normal">{t("purchases.compare.conditions")}</th>
            {quotes.map((q) => (
              <td key={q.id} className="px-3 py-2 text-right">
                {[q.leadTime !== null ? t("purchases.compare.leadTime", { n: q.leadTime }) : null, q.warranty !== null ? t("purchases.compare.warranty", { n: q.warranty }) : null,
                  q.incoterm, q.trainingIncluded ? t("fields.training_included") : null].filter(Boolean).join(" · ") || "—"}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
