import "server-only";
import { cache } from "react";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { findRate, type FxRate } from "@/lib/domain/money";
import type { CurrencyRef } from "@/lib/domain/today";
import { serverToday } from "@/lib/time/server";

/**
 * Référence pour désigner la devise principale d'un tableau (audit 2026-12-12) : jamais de comparaison de montants bruts
 * entre devises. Devise préférée = celle de l'entité filtrée, sinon la plus fréquente des entités actives ;
 * équivalences = derniers taux enregistrés (Paramètres › Taux) vers cette devise.
 */
export const currencyRef = cache(async (entity: string | null = null): Promise<CurrencyRef> => {
  const today = await serverToday();
  return dbAsCurrentUser(async (tx) => {
    const [pref] = entity
      ? await tx`SELECT currency FROM legal_entities WHERE id = ${entity}`
      : await tx`SELECT currency FROM legal_entities WHERE archived_at IS NULL GROUP BY currency ORDER BY count(*) DESC, min(created_at) LIMIT 1`;
    const preferred = pref ? String(pref.currency) : null;
    if (!preferred) return { preferred: null, toRef: {} };
    const rates = (await tx`SELECT base_currency, quote_currency, rate::text AS rate, rate_date::text AS rate_date, source FROM fx_rates
      WHERE rate_date <= ${today} AND (base_currency = ${preferred} OR quote_currency = ${preferred})`) as unknown as FxRate[];
    const toRef: Record<string, number> = { [preferred]: 1 };
    for (const r of rates) {
      const other = r.base_currency === preferred ? r.quote_currency : r.base_currency;
      if (toRef[other] !== undefined) continue;
      const fx = findRate(rates, other, preferred, today);
      if (fx) toRef[other] = fx.rate.toNumber();
    }
    return { preferred, toRef };
  });
});
