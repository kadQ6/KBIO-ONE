import "server-only";
import type { Tx } from "@/lib/db";
import { findRate, type FxRate } from "@/lib/domain/money";

/** Taux daté (direct ou inverse, dernier ≤ date) ; erreur FXMISS si absent — jamais de conversion implicite. */
export async function resolveFx(tx: Tx, from: string, to: string, onDate: string): Promise<{ fx_rate: string; fx_date: string; fx_source: string }> {
  if (from === to) return { fx_rate: "1", fx_date: onDate, fx_source: "—" };
  const rates = await tx<FxRate[]>`SELECT base_currency, quote_currency, rate::text AS rate, rate_date::text AS rate_date, source FROM fx_rates
    WHERE (base_currency = ${from} AND quote_currency = ${to}) OR (base_currency = ${to} AND quote_currency = ${from})`;
  const r = findRate(rates, from, to, onDate);
  if (!r) throw Object.assign(new Error("FX"), { code: "FXMISS" });
  return { fx_rate: r.rate.toDecimalPlaces(10).toString(), fx_date: r.date, fx_source: r.inverted ? `${r.source} (inverse)` : r.source };
}
