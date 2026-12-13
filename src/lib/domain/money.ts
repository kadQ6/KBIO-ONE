import Decimal from "decimal.js";

Decimal.set({ precision: 34, rounding: Decimal.ROUND_HALF_UP });
export { Decimal };

export type Num = Decimal.Value;
export const D = (v: Num | null | undefined): Decimal => new Decimal(v ?? 0);

/** Arrondi monétaire (2 décimales par défaut ; 0 pour DJF, RWF, XOF, XAF, GNF…). */
const ZERO_DECIMAL = new Set(["DJF", "RWF", "XOF", "XAF", "GNF", "KMF", "BIF", "JPY", "KRW", "VND", "UGX", "CLP", "PYG"]);
export function currencyDecimals(ccy: string): number {
  return ZERO_DECIMAL.has(ccy.toUpperCase()) ? 0 : 2;
}
export function roundMoney(v: Num, ccy: string): Decimal {
  return D(v).toDecimalPlaces(currencyDecimals(ccy));
}

/**
 * Valeur d'acquisition d'une unité issue d'une commande : PU HT × taux figé de la commande, arrondie selon la devise du projet.
 * Taux absent = 1 (commande déjà en devise du projet).
 */
export function acquisitionFromOrder(unitPrice: Num, fxRate: Num | null | undefined, projectCurrency: string): string {
  const v = roundMoney(D(unitPrice).mul(D(fxRate ?? 1)), projectCurrency);
  return v.toFixed(currencyDecimals(projectCurrency));
}

export interface FxRate { base_currency: string; quote_currency: string; rate: string | number; rate_date: string; source: string }

/**
 * Taux pour convertir `from` → `to` à une date : taux direct le plus récent ≤ date, sinon inverse.
 * Retourne null si aucun taux : l'appelant doit afficher « taux manquant » et NE PAS additionner.
 */
export function findRate(rates: FxRate[], from: string, to: string, onDate: string): { rate: Decimal; date: string; source: string; inverted: boolean } | null {
  if (from === to) return { rate: D(1), date: onDate, source: "identité", inverted: false };
  const eligible = rates.filter((r) => r.rate_date <= onDate).sort((a, b) => b.rate_date.localeCompare(a.rate_date));
  const direct = eligible.find((r) => r.base_currency === from && r.quote_currency === to);
  const inverse = eligible.find((r) => r.base_currency === to && r.quote_currency === from);
  const pick = direct && (!inverse || direct.rate_date >= inverse.rate_date) ? direct : inverse;
  if (!pick) return null;
  return pick === direct
    ? { rate: D(pick.rate), date: pick.rate_date, source: pick.source, inverted: false }
    : { rate: D(1).div(D(pick.rate)), date: pick.rate_date, source: pick.source, inverted: true };
}

/** Parse un nombre saisi/importé : « 1 234,56 », « 1,234.56 », « 12.5 € », « (100) ». */
export function parseLooseNumber(input: unknown): { value: Decimal | null; ambiguous: boolean } {
  if (typeof input === "number") return Number.isFinite(input) ? { value: D(input), ambiguous: false } : { value: null, ambiguous: false };
  if (input === null || input === undefined) return { value: null, ambiguous: false };
  let s = String(input).trim();
  if (!s) return { value: null, ambiguous: false };
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  s = s.replace(/[^\d,.\-]/g, "");
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); }
  if (!/\d/.test(s)) return { value: null, ambiguous: false };
  let ambiguous = false;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? "," : ".";
    const thou = dec === "," ? "." : ",";
    s = s.split(thou).join("").replace(dec, ".");
  } else if (lastComma >= 0) {
    const parts = s.split(",");
    if (parts.length === 2 && parts[1]!.length === 3 && parts[0]!.length <= 3) ambiguous = true; // « 1,234 » : mille ou décimale ?
    s = parts.length > 2 ? parts.join("") : s.replace(",", ".");
  } else if (lastDot >= 0) {
    const parts = s.split(".");
    if (parts.length > 2) s = parts.join("");
    else if (parts[1]!.length === 3 && parts[0]!.length <= 3) ambiguous = true;
  }
  try {
    const v = D(s);
    return { value: negative ? v.neg() : v, ambiguous };
  } catch {
    return { value: null, ambiguous: false };
  }
}
