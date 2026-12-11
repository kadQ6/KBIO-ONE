import type postgres from "postgres";

export type Tx = postgres.TransactionSql;

export interface DbContext {
  userId: string;
  tenantId: string;
  source?: string;
  /** Fuseau de l'utilisateur (validé) : `current_date` et les conversions de dates SQL suivent son jour, comme l'affichage. */
  timeZone?: string;
}

/**
 * Exécute `fn` dans une transaction sous le rôle restreint `app_authenticated`
 * avec le contexte utilisateur/tenant. Toute requête est alors filtrée par RLS.
 * C'est l'UNIQUE chemin d'accès aux données métier.
 */
export async function runAsUser<T>(sql: postgres.Sql, ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', ${ctx.userId}, true),
                    set_config('app.tenant_id', ${ctx.tenantId}, true),
                    set_config('app.source', ${ctx.source ?? "app"}, true)`;
    if (ctx.timeZone) await tx`SELECT set_config('TimeZone', ${ctx.timeZone}, true)`;
    await tx`SET LOCAL ROLE app_authenticated`;
    return fn(tx);
  }) as Promise<T>;
}

/**
 * Accès système (RLS contournée) sous le rôle `kbio_system` (migration 0034) : lecture/écriture des données,
 * aucun DDL, journal d'audit en ajout seul. Réservé à l'authentification, au seed et aux jobs.
 * Ne jamais l'utiliser pour une requête utilisateur.
 */
export async function runAsSystem<T>(sql: postgres.Sql, fn: (tx: Tx) => Promise<T>, source = "system"): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`SELECT set_config('app.source', ${source}, true)`;
    await tx`SET LOCAL ROLE kbio_system`;
    return fn(tx);
  }) as Promise<T>;
}
