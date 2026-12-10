import "server-only";
import { cookies } from "next/headers";
import { DEFAULT_TIME_ZONE, isTimeZone, TZ_COOKIE } from "@/i18n/config";
import { isoDayIn } from "@/lib/domain/today";

/** Fuseau de l'utilisateur (cookie du navigateur, comme l'affichage) ; Europe/Paris hors requête (tâches planifiées). */
export async function requestTimeZone(): Promise<string> {
  try {
    const tz = (await cookies()).get(TZ_COOKIE)?.value;
    return isTimeZone(tz) ? tz : DEFAULT_TIME_ZONE;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** « Aujourd'hui » (AAAA-MM-JJ) dans le fuseau de l'utilisateur. À utiliser à la place de `new Date().toISOString().slice(0, 10)`. */
export async function serverToday(): Promise<string> {
  return isoDayIn(await requestTimeZone());
}
