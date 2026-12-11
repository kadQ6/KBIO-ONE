import Decimal from "decimal.js";
/**
 * Comparateur d'achats : coût rendu destination par fournisseur = acquisition + transport + assurance + douane + frais à destination + options retenues.
 * Fonction pure, utilisée côté serveur (rendu initial) et côté client (recalcul immédiat à la saisie).
 * `rate` convertit la devise du devis vers la devise de comparaison ; sans taux, le devis n'est pas classé.
 */
export interface CostItem { id: string; acquisition: number; transport: number; options: number; customs?: number; insurance?: number; destination?: number; rate: number | null }
export interface CostResult { id: string; total: number; converted: number | null; gap: number | null; gapPct: number | null; best: boolean }

// Calculs en décimal exact (règle montants) : pas d'erreur d'arrondi binaire sur le classement ni sur les écarts
const dec = (v: number | null | undefined) => new Decimal(Number.isFinite(v) ? (v as number) : 0);
const r2 = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export function rankCosts(items: CostItem[]): CostResult[] {
  const rows = items.map((i) => {
    const total = r2(dec(i.acquisition).plus(dec(i.transport)).plus(dec(i.insurance)).plus(dec(i.customs)).plus(dec(i.destination)).plus(dec(i.options)));
    return { id: i.id, total, converted: i.rate === null ? null : r2(total.mul(dec(i.rate))) };
  });
  const comparable = rows.filter((r) => r.converted !== null && r.converted.gt(0)).map((r) => r.converted!);
  const best = comparable.length ? Decimal.min(...comparable) : null;
  return rows.map((r) => {
    const ok = best !== null && r.converted !== null && r.converted.gt(0);
    return {
      id: r.id, total: r.total.toNumber(), converted: r.converted ? r.converted.toNumber() : null,
      gap: ok ? r2(r.converted!.minus(best!)).toNumber() : null,
      gapPct: ok && best!.gt(0) ? r.converted!.minus(best!).div(best!).mul(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toNumber() : null,
      best: ok && r.converted!.eq(best!),
    };
  });
}

/** Saisie tolérante : « 1 234,50 », « 1234.5 », vide = 0. Renvoie null si la valeur est invalide ou négative. */
export function parseAmount(input: string): number | null {
  const s = input.replace(/[\s  ]/g, "").replace(",", ".");
  if (s === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Number(s);
}

/** Durée de comparaison du coût global (années). */
export const TCO_YEARS = 5;
/**
 * Coût global sur N ans (2026-12-11), dans la devise de comparaison : coût rendu + consommables annuels × N
 * + maintenance annuelle × années hors garantie (max(0, N − garantie)). Sans taux de change : non calculé.
 * Consommables ou maintenance non renseignés : comptés à 0 et signalés (`incomplete`).
 */
export function lifecycleCost(i: { converted: number | null; rate: number | null; warrantyMonths: number | null; consumablesAnnual: number | null; maintenanceAnnual: number | null }, years = TCO_YEARS) {
  if (i.converted === null || i.rate === null) return null;
  const warrantyYears = new Decimal(i.warrantyMonths ?? 0).div(12);
  const paidYears = Decimal.max(new Decimal(years).minus(warrantyYears), 0);
  const consumables = dec(i.consumablesAnnual).mul(years).mul(dec(i.rate));
  const maintenance = dec(i.maintenanceAnnual).mul(paidYears).mul(dec(i.rate));
  return { total: r2(dec(i.converted).plus(consumables).plus(maintenance)).toNumber(), consumables: r2(consumables).toNumber(), maintenance: r2(maintenance).toNumber(),
    paidYears: paidYears.toDecimalPlaces(2).toNumber(), incomplete: i.consumablesAnnual === null || i.maintenanceAnnual === null };
}
