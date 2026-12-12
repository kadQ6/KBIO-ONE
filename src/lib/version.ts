import "server-only";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { withSystem } from "@/lib/db";

/**
 * Audit 2026-12 — Qualification : version réellement en service.
 * commit = APP_COMMIT, inscrit dans l'image à la construction (ARG GIT_SHA du Dockerfile, fourni par les scripts de déploiement) ;
 * appliedMigration = dernière ligne de schema_migrations ; expectedMigration = dernier fichier de migration livré dans l'image.
 * upToDate = faux si la base n'a pas toutes les migrations du code en service (ou l'inverse).
 */
export type AppVersion = { commit: string | null; appliedMigration: string | null; expectedMigration: string | null; upToDate: boolean };

export function deployedCommit(): string | null {
  const c = process.env.APP_COMMIT?.trim();
  return c && /^[0-9a-f]{7,40}$/i.test(c) ? c.toLowerCase() : null;
}

const cache = new Map<string, string | null>();
/** Les fichiers livrés ne changent pas pendant la vie du processus : lus une fois par dossier. */
export async function expectedMigration(dir = path.join(process.cwd(), "db", "migrations")): Promise<string | null> {
  if (cache.has(dir)) return cache.get(dir)!;
  const files = await readdir(dir).catch(() => [] as string[]);
  const ups = files.filter((f) => /^\d{4}_.+\.sql$/.test(f) && !f.endsWith(".down.sql")).sort();
  const last = ups.at(-1) ?? null;
  cache.set(dir, last);
  return last;
}

export async function appliedMigration(): Promise<string | null> {
  const [r] = await withSystem((tx) => tx`SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1`, "version");
  return (r?.name as string | undefined) ?? null;
}

export async function appVersion(): Promise<AppVersion> {
  const [applied, expected] = await Promise.all([appliedMigration().catch(() => null), expectedMigration()]);
  return { commit: deployedCommit(), appliedMigration: applied, expectedMigration: expected, upToDate: !!applied && applied === expected };
}
