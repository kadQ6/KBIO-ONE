/**
 * Comparateur d'achats : coût rendu par fournisseur = acquisition + transport + options retenues.
 * Fonction pure, utilisée côté serveur (rendu initial) et côté client (recalcul immédiat à la saisie).
 * `rate` convertit la devise du devis vers la devise de comparaison ; sans taux, le devis n'est pas classé.
 */
export interface CostItem { id: string; acquisition: number; transport: number; options: number; rate: number | null }
export interface CostResult { id: string; total: number; converted: number | null; gap: number | null; gapPct: number | null; best: boolean }

const round2 = (v: number) => Math.round(v * 100) / 100;

export function rankCosts(items: CostItem[]): CostResult[] {
  const rows = items.map((i) => {
    const total = round2((i.acquisition || 0) + (i.transport || 0) + (i.options || 0));
    return { id: i.id, total, converted: i.rate === null ? null : round2(total * i.rate) };
  });
  const comparable = rows.filter((r) => r.converted !== null && r.converted > 0).map((r) => r.converted!);
  const best = comparable.length ? Math.min(...comparable) : null;
  return rows.map((r) => {
    const ok = best !== null && r.converted !== null && r.converted > 0;
    return {
      ...r,
      gap: ok ? round2(r.converted! - best!) : null,
      gapPct: ok && best! > 0 ? Math.round(((r.converted! - best!) / best!) * 1000) / 10 : null,
      best: ok && r.converted === best,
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
