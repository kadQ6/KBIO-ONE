import type postgres from "postgres";

/** Mot de passe accepté pour kbio_app : généré au déploiement (openssl rand -hex), jamais choisi à la main. */
export const APP_PASSWORD_RE = /^[A-Za-z0-9]{32,128}$/;

/**
 * Active la connexion du rôle applicatif `kbio_app` (migration 0034) avec le mot de passe fourni (idempotent).
 * Exécuté par le propriétaire, au déploiement, après les migrations. Le mot de passe n'est jamais journalisé.
 */
export async function enableAppLogin(sql: postgres.Sql, password: string): Promise<void> {
  if (!APP_PASSWORD_RE.test(password)) throw new Error("APP_DB_PASSWORD invalide : 32 à 128 caractères alphanumériques attendus");
  // Pas de paramètre possible dans ALTER ROLE : valeur contrôlée par APP_PASSWORD_RE (aucune apostrophe possible)
  await sql.unsafe(`ALTER ROLE kbio_app WITH LOGIN PASSWORD '${password}'`);
}
