import { D, roundMoney, type Num } from "@/lib/domain/money";
import type Decimal from "decimal.js";

export interface PayrollCostLine { personId: string; month: string; currency: string; cost: Num }
export interface MonthAllocation { personId: string; month: string; projectId: string; percent: Num }
export interface ProjectShare { personId: string; projectId: string | null; currency: string; amount: Decimal }

/**
 * Répartit le coût de chaque ligne de paie (salarié × mois) entre ses projets selon les affectations RH du même mois.
 * Le reste (non affecté) va à projectId = null (« hors projet » : structure, commercial, congés…). Aucune addition entre devises :
 * les montants restent dans la devise de la paie. Les affectations sont bornées à 100 % en base.
 */
export function splitPayrollByProject(lines: PayrollCostLine[], allocs: MonthAllocation[]): ProjectShare[] {
  const out = new Map<string, ProjectShare>();
  const add = (personId: string, projectId: string | null, currency: string, amount: Decimal) => {
    if (amount.isZero()) return;
    const k = `${personId}|${projectId ?? ""}|${currency}`;
    const cur = out.get(k);
    if (cur) cur.amount = cur.amount.plus(amount);
    else out.set(k, { personId, projectId, currency, amount });
  };
  for (const l of lines) {
    const cost = D(l.cost);
    const mine = allocs.filter((a) => a.personId === l.personId && a.month.slice(0, 7) === l.month.slice(0, 7));
    let used = D(0);
    for (const a of mine) {
      // Arrondi selon la devise (DJF : sans décimale) ; le reste revient au « hors projet », le total est conservé
      const part = roundMoney(cost.mul(D(a.percent)).div(100), l.currency);
      used = used.plus(part);
      add(l.personId, a.projectId, l.currency, part);
    }
    add(l.personId, null, l.currency, cost.minus(used));
  }
  return [...out.values()];
}
