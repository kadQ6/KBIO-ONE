import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/feedback";
import type { ProjectFinance } from "@/lib/domain/finance";
import { cn } from "@/lib/utils";

/** Tableau de bord financier d'un projet (devise projet ; aucune valeur inventée : « — » si non calculable). */
export async function FinanceKpis({ fin, currency }: { fin: ProjectFinance; currency: string }) {
  const t = await getTranslations("finance");
  const fmt = await getFormatter();
  const m = (v: { toString(): string } | null) => (v === null ? "—" : fmt.number(Number(v.toString()), { style: "currency", currency }));
  const groups: { title: string; items: [string, string, boolean?][] }[] = [
    { title: "", items: [[t("kpi.contracted"), m(fin.contracted)], [t("kpi.invoiced"), m(fin.invoiced)], [t("kpi.remainingToInvoice"), m(fin.remainingToInvoice)],
      [t("kpi.collected"), m(fin.collected)], [t("kpi.receivableOpen"), m(fin.receivableOpen)], [t("kpi.receivableDue"), m(fin.receivableDue), fin.receivableDue.gt(0)]] },
    { title: "", items: [[t("kpi.budget"), fin.budget ? m(fin.budget) : t("kpi.noBudget")], [t("kpi.committed"), m(fin.committed), fin.overBudget],
      [t("kpi.remainingToCommit"), m(fin.remainingToCommit), !!fin.remainingToCommit?.isNegative()], [t("kpi.incurred"), m(fin.incurred)],
      [t("kpi.disbursed"), m(fin.disbursed)], [t("kpi.payableOpen"), m(fin.payableOpen)]] },
    { title: "", items: [[t("kpi.treasury"), m(fin.treasury), fin.treasury.isNegative()], [t("kpi.estimatedFinalCost"), m(fin.estimatedFinalCost)],
      [t("kpi.margin"), fin.margin ? m(fin.margin) : t("kpi.noContract"), !!fin.margin?.isNegative()],
      [t("kpi.marginRate"), fin.marginRate ? `${fmt.number(fin.marginRate.mul(100).toNumber(), { maximumFractionDigits: 1 })} %` : "—"]] },
  ];
  return (
    <div className="space-y-3">
      {fin.overBudget && <Badge tone="danger">{t("kpi.overBudget")}</Badge>}
      {groups.map((g, i) => (
        <dl key={i} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {g.items.map(([k, v, alert]) => (
            <div key={k} className="rounded-lg border border-border bg-surface p-3">
              <dt className="text-xs text-muted">{k}</dt>
              <dd className={cn("text-base font-semibold", alert && "text-danger")}>{v}</dd>
            </div>
          ))}
        </dl>
      ))}
      <p className="text-xs text-muted">{t("definitions")}</p>
    </div>
  );
}
