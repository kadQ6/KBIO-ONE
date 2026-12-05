export const LOCALES = ["fr", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "fr";
export const LOCALE_COOKIE = "kbio_locale";
export function isLocale(v: unknown): v is Locale {
  return typeof v === "string" && (LOCALES as readonly string[]).includes(v);
}

/** Fuseau horaire d'affichage : détecté dans le navigateur (cookie), Europe/Paris par défaut. */
export const TZ_COOKIE = "kbio_tz";
export const DEFAULT_TIME_ZONE = "Europe/Paris";
export function isTimeZone(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 64 || !/^[A-Za-z_+\-/0-9]+$/.test(v)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; }
}
