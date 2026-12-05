import "server-only";
import { withSystem } from "@/lib/db";

/**
 * Politique de conservation (configurable par variables d'environnement, en jours).
 * Ne purge que des données techniques ; jamais l'audit, les pièces ni les données métier.
 */
export function retention() {
  const n = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isInteger(v) && v >= 1 ? v : d; };
  return {
    loginAttempts: n("RETENTION_LOGIN_ATTEMPTS_DAYS", 30),
    expiredSessions: n("RETENTION_SESSIONS_DAYS", 7),
    invitations: n("RETENTION_INVITATIONS_DAYS", 90),
    syncJobs: n("RETENTION_SYNC_JOBS_DAYS", 180),
  };
}

export async function runMaintenance(): Promise<Record<string, number>> {
  const r = retention();
  return withSystem(async (tx) => {
    const del = async (q: PromiseLike<ArrayLike<unknown>>) => (await q).length;
    return {
      loginAttempts: await del(tx`DELETE FROM login_attempts WHERE created_at < now() - make_interval(days => ${r.loginAttempts}) RETURNING 1`),
      sessions: await del(tx`DELETE FROM sessions WHERE expires_at < now() - make_interval(days => ${r.expiredSessions}) RETURNING 1`),
      invitations: await del(tx`DELETE FROM invitations WHERE accepted_at IS NULL AND (expires_at < now() - make_interval(days => ${r.invitations}) OR revoked_at < now() - make_interval(days => ${r.invitations})) RETURNING 1`),
      syncJobs: await del(tx`DELETE FROM sync_jobs WHERE status <> 'en_cours' AND started_at < now() - make_interval(days => ${r.syncJobs}) RETURNING 1`),
    };
  }, "maintenance");
}
