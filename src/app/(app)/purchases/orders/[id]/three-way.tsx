import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Card, EmptyState } from "@/components/ui/feedback";
import type { threeWayMatch } from "@/lib/domain/finance";
import { cn } from "@/lib/utils";

/** Fiche commande › contrôle à trois voies (2026-12-11) : commandé / reçu / facturé ligne à ligne, écarts de quantité, de prix et de référence. */
export async function ThreeWayCard({ match, currency, hasInvoices }: { match: ReturnType<typeof threeWayMatch>; currency: string; hasInvoices: boolean }) {
  const t = await getTranslations("threeWay");
  const fmt = await getFormatter();
  const qty = (v: { toNumber(): number }) => fmt.number(v.toNumber(), { maximumFractionDigits: 4 });
  const money = (v: { toNumber(): number } | number) => fmt.number(typeof v === "number" ? v : v.toNumber(), { style: "currency", currency, maximumFractionDigits: 4 });
  const { rows, unmatched, summary } = match;
  return (
    <Card className="mt-4">
      <h2 id="commande-controle" className="mb-1 scroll-mt-20 text-sm font-semibold">{t("title")}</h2>
      <p className="mb-3 text-sm text-muted">
        {!hasInvoices ? t("noInvoice") : summary.gaps === 0 && summary.unmatched === 0 ? t("allOk", { ok: summary.ok, n: summary.lines }) : t("summary", { gaps: summary.gaps, n: summary.lines, unmatched: summary.unmatched })}
        {!summary.priceDelta.isZero() && <> · <span className="font-medium text-danger">{t("priceDelta", { amount: money(summary.priceDelta) })}</span></>}
      </p>
      {rows.length === 0 ? <EmptyState title={t("noLines")} /> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-sm">
            <thead><tr className="text-left text-xs text-muted">
              <th className="py-1 pr-2">{t("line")}</th><th className="py-1 pr-2 text-right">{t("ordered")}</th><th className="py-1 pr-2 text-right">{t("received")}</th>
              <th className="py-1 pr-2 text-right">{t("invoiced")}</th><th className="py-1 pr-2 text-right">{t("price")}</th><th className="py-1">{t("status")}</th>
            </tr></thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => {
                const issues = [r.gaps.overOrdered && t("gap.overOrdered"), r.gaps.overReceived && !r.gaps.overOrdered && t("gap.overReceived"),
                  r.gaps.price && t("gap.price", { prices: r.invoicedPrices.map((p) => money(Number(p))).join(", ") }),
                  r.gaps.reference && t("gap.reference", { refs: r.invoicedRefs.join(", ") })].filter(Boolean) as string[];
                return (
                  <tr key={r.id} data-status={r.status} className="align-top">
                    <td className="py-1.5 pr-2"><span className="text-muted">{r.line_no}.</span> {r.reference && <span className="font-mono text-xs">{r.reference} · </span>}{r.designation}
                      {r.invoices.length > 0 && <span className="block text-xs text-muted">{r.invoices.map((i, k) => <span key={i.id}>{k > 0 && ", "}<Link href={`/finance/invoices/${i.id}`} className="hover:underline">{i.number}</Link></span>)}</span>}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{qty(r.ordered)}</td>
                    <td className={cn("py-1.5 pr-2 text-right tabular-nums", r.received.lt(r.ordered) && "text-warn")}>{qty(r.received)}</td>
                    <td className={cn("py-1.5 pr-2 text-right tabular-nums", (r.gaps.overReceived || r.gaps.overOrdered) && "font-semibold text-danger")}>{qty(r.invoiced)}</td>
                    <td className={cn("py-1.5 pr-2 text-right tabular-nums", r.gaps.price && "font-semibold text-danger")}>{money(r.unit_price)}</td>
                    <td className="py-1.5">
                      <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", r.status === "ok" ? "bg-ok/10 text-ok" : r.status === "ecart" ? "bg-danger/10 text-danger" : "bg-warn/10 text-warn")}>
                        {r.status === "ok" ? "✓ " : r.status === "ecart" ? "⚠ " : ""}{t(`st.${r.status}`)}</span>
                      {issues.length > 0 && <ul className="mt-1 text-xs text-danger">{issues.map((x) => <li key={x}>{x}</li>)}</ul>}
                      {r.status === "en_cours" && r.toInvoice.gt(0) && <span className="mt-1 block text-xs text-muted">{t("toInvoice", { n: qty(r.toInvoice) })}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {unmatched.length > 0 && (
        <div className="mt-3 rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm">
          <p className="font-medium text-fg">{t("unmatched", { n: unmatched.length })}</p>
          <ul className="mt-1 text-muted">{unmatched.map((u, k) => <li key={k}><Link href={`/finance/invoices/${u.invoice_id}`} className="hover:underline">{u.number}</Link> · {u.description} · {String(u.quantity)} × {money(Number(u.unit_price))}</li>)}</ul>
        </div>
      )}
      <p className="mt-2 text-xs text-muted">{t("method")}</p>
    </Card>
  );
}
