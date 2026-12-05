import { timingSafeEqual } from "node:crypto";

/** Appels planifiés : `Authorization: Bearer $CRON_SECRET` (≥ 16 caractères), comparaison à temps constant. */
export function cronAuthorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const got = Buffer.from(header ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}
