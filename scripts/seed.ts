/**
 * Données FICTIVES de développement/staging. Ne jamais exécuter en production.
 * Tous les noms sont préfixés [FICTIF] ou utilisent le domaine exemple.test.
 */
import "dotenv/config";
import postgres from "postgres";
import { hashPassword } from "../src/lib/auth/crypto";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL manquant");
if (process.env.NODE_ENV === "production") throw new Error("Seed interdit en production");

const PASSWORD = process.env.SEED_PASSWORD ?? "Demo-kbio-2026";
const sql = postgres(url, { max: 1, onnotice: () => {} });

await sql.begin(async (tx) => {
  await tx`SELECT set_config('app.source', 'seed', true)`;
  const hash = await hashPassword(PASSWORD);
  const tenant = async (slug: string, name: string) =>
    (await tx`INSERT INTO tenants (name, slug) VALUES (${name}, ${slug})
              ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`)[0]!.id as string;
  const user = async (email: string, name: string) =>
    (await tx`INSERT INTO users (email, full_name, password_hash) VALUES (${email}, ${name}, ${hash})
              ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name, password_hash = EXCLUDED.password_hash RETURNING id`)[0]!.id as string;
  const member = (t: string, u: string, role: string) =>
    tx`INSERT INTO memberships (tenant_id, user_id, role) VALUES (${t}, ${u}, ${role}) ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role`;
  const entity = (t: string, code: string, name: string, country: string, currency: string) =>
    tx`INSERT INTO legal_entities (tenant_id, code, name, country, currency) VALUES (${t}, ${code}, ${name}, ${country}, ${currency})
       ON CONFLICT (tenant_id, code) DO NOTHING`;

  const demo = await tenant("demo-kbio", "[FICTIF] Groupe Démo");
  const other = await tenant("autre-tenant", "[FICTIF] Autre société");
  await entity(demo, "DEMO-FR", "[FICTIF] Démo Ingénierie France", "FR", "EUR");
  await entity(demo, "DEMO-DJ", "[FICTIF] Démo Djibouti", "DJ", "DJF");
  await entity(demo, "DEMO-RW", "[FICTIF] Démo Rwanda", "RW", "RWF");
  await entity(other, "AUTRE", "[FICTIF] Autre société SAS", "FR", "EUR");

  for (const [email, name, role] of [
    ["admin@exemple.test", "Alice Admin (fictif)", "admin"],
    ["direction@exemple.test", "David Direction (fictif)", "direction"],
    ["cdp@exemple.test", "Camille Projet (fictif)", "chef_projet"],
    ["tech@exemple.test", "Théo Technicien (fictif)", "technicien"],
    ["finance@exemple.test", "Fanny Finance (fictif)", "finance"],
    ["lecture@exemple.test", "Léo Lecture (fictif)", "lecture"],
  ] as const) {
    await member(demo, await user(email, name), role);
  }
  await member(other, await user("autre@exemple.test", "Olivia Autre (fictif)"), "admin");
});
await sql.end();
console.log(`Seed fictif appliqué. Comptes *@exemple.test, mot de passe : ${PASSWORD}`);
