import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "db/migrations");

async function listMigrations(): Promise<string[]> {
  const files = await readdir(MIGRATIONS_DIR);
  return files.filter((f) => /^\d{4}_.+\.sql$/.test(f) && !f.endsWith(".down.sql")).sort();
}

/** Applique les migrations manquantes, chacune dans sa transaction. */
export async function migrateUp(url: string, log: (m: string) => void = console.log): Promise<string[]> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  const applied: string[] = [];
  try {
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const done = new Set((await sql<{ name: string }[]>`SELECT name FROM schema_migrations`).map((r) => r.name));
    for (const file of await listMigrations()) {
      if (done.has(file)) continue;
      const body = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`INSERT INTO schema_migrations (name) VALUES (${file})`;
      });
      applied.push(file);
      log(`✔ ${file}`);
    }
  } finally {
    await sql.end();
  }
  return applied;
}

/** Annule la dernière migration appliquée (requiert le fichier .down.sql). */
export async function migrateDown(url: string, log: (m: string) => void = console.log): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const [last] = await sql<{ name: string }[]>`SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1`;
    if (!last) return log("Aucune migration à annuler.");
    const downFile = last.name.replace(/\.sql$/, ".down.sql");
    const body = await readFile(path.join(MIGRATIONS_DIR, downFile), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`DELETE FROM schema_migrations WHERE name = ${last.name}`;
    });
    log(`↩ ${last.name}`);
  } finally {
    await sql.end();
  }
}
