import { z } from "zod";

/** Sous-ensemble ISO 4217 courant ; d'autres codes valides à 3 lettres restent acceptés. */
export const CURRENCIES = ["EUR", "USD", "XOF", "XAF", "DJF", "RWF", "MAD", "TND", "GNF", "CDF", "KES", "GBP", "CHF"] as const;

export const currencyCode = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "ISO 4217");
export const countryCode = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "ISO 3166-1 alpha-2");
export const uuid = z.uuid();
export const optionalText = (max = 2000) => z.string().trim().max(max).nullish().transform((v) => v || null);
export const requiredText = (max = 200) => z.string().trim().min(1).max(max);
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().transform((v) => v || null);
