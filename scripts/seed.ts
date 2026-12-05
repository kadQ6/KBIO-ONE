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

  // Référentiels et projets fictifs (idempotent : uniquement si le tenant n'a aucun projet)
  const [{ n }] = (await tx`SELECT count(*)::int AS n FROM projects WHERE tenant_id = ${demo}`) as unknown as [{ n: number }];
  if (n === 0) {
    const [cdp] = await tx`SELECT id FROM users WHERE email = 'cdp@exemple.test'`;
    const [tech] = await tx`SELECT id FROM users WHERE email = 'tech@exemple.test'`;
    await tx`SELECT set_config('app.user_id', ${cdp!.id}, true), set_config('app.tenant_id', ${demo}, true)`;
    const [ent] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${demo} AND code = 'DEMO-DJ'`;
    const org = async (name: string, kinds: string[], country: string, city: string) =>
      (await tx`INSERT INTO organizations (tenant_id, name, kinds, country, city) VALUES (${demo}, ${name}, ${kinds}, ${country}, ${city}) RETURNING id`)[0]!.id as string;
    const hosp = await org("[FICTIF] Hôpital Général de Démo", ["hopital", "client"], "DJ", "Djibouti");
    const sup = await org("[FICTIF] Fournisseur Médical Démo", ["fournisseur"], "FR", "Lyon");
    await org("[FICTIF] Ministère de la Santé Démo", ["ministere"], "DJ", "Djibouti");
    await tx`INSERT INTO contacts (tenant_id, organization_id, first_name, last_name, job_title, email) VALUES
      (${demo}, ${hosp}, 'Amina', 'Exemple (fictif)', 'Directrice technique', 'amina@exemple.test'),
      (${demo}, ${sup}, 'Marc', 'Exemple (fictif)', 'Commercial export', 'marc@exemple.test')`;
    const [site] = await tx`INSERT INTO sites (tenant_id, organization_id, name, country, city) VALUES (${demo}, ${hosp}, '[FICTIF] Site principal', 'DJ', 'Djibouti') RETURNING id`;
    const [pr] = await tx`INSERT INTO projects (tenant_id, code, title, legal_entity_id, client_org_id, project_type, country, manager_id, currency, start_date, status)
      VALUES (${demo}, 'DEMO-DJ-2026-001', '[FICTIF] Installation bloc opératoire', ${ent!.id}, ${hosp}, 'installation', 'DJ', ${cdp!.id}, 'DJF', current_date - 30, 'preparation') RETURNING id`;
    await tx`UPDATE projects SET status = 'actif' WHERE id = ${pr!.id}`;
    await tx`INSERT INTO project_sites (tenant_id, project_id, site_id) VALUES (${demo}, ${pr!.id}, ${site!.id})`;
    await tx`INSERT INTO project_members (tenant_id, project_id, user_id, project_role) VALUES (${demo}, ${pr!.id}, ${tech!.id}, 'technicien')`;
    await tx`INSERT INTO milestones (tenant_id, project_id, title, due_date, status) VALUES
      (${demo}, ${pr!.id}, 'Réception matériel', current_date - 5, 'atteint'),
      (${demo}, ${pr!.id}, 'Prérequis électriques validés', current_date - 2, 'en_cours'),
      (${demo}, ${pr!.id}, 'Mise en service', current_date + 10, 'prevu')`;
    await tx`INSERT INTO actions (tenant_id, project_id, title, owner_id, due_date, priority, status) VALUES
      (${demo}, ${pr!.id}, 'Relancer l''électricien pour la conformité', ${cdp!.id}, current_date - 1, 1, 'a_faire'),
      (${demo}, ${pr!.id}, 'Planifier la formation des utilisateurs', ${cdp!.id}, current_date + 3, 3, 'a_faire')`;
    await tx`INSERT INTO risks (tenant_id, project_id, title, probability, impact, mitigation) VALUES
      (${demo}, ${pr!.id}, 'Retard de dédouanement', 4, 4, 'Anticiper les documents transitaire')`;
    await tx`INSERT INTO reservations (tenant_id, project_id, title, is_blocking, site_id) VALUES
      (${demo}, ${pr!.id}, 'Prise de terre non conforme salle 2', true, ${site!.id})`;
    await tx`INSERT INTO activities (tenant_id, project_id, kind, body) VALUES
      (${demo}, ${pr!.id}, 'visite', 'Visite de site : salles prêtes sauf salle 2 (prise de terre).')`;
  }

  // Parc biomédical fictif (idempotent : uniquement si le tenant n'a aucun équipement)
  const [{ ne }] = (await tx`SELECT count(*)::int AS ne FROM equipment WHERE tenant_id = ${demo}`) as unknown as [{ ne: number }];
  if (ne === 0) {
    const [cdp] = await tx`SELECT id FROM users WHERE email = 'cdp@exemple.test'`;
    await tx`SELECT set_config('app.user_id', ${cdp!.id}, true), set_config('app.tenant_id', ${demo}, true)`;
    const [site] = await tx`SELECT id, organization_id FROM sites WHERE tenant_id = ${demo} ORDER BY created_at LIMIT 1`;
    const [eq] = await tx`INSERT INTO equipment (tenant_id, designation, family, manufacturer, model, serial_number, organization_id, site_id, criticality, commissioned_on)
      VALUES (${demo}, '[FICTIF] Moniteur multiparamétrique', 'Monitorage', '[FICTIF] FabriDémo', 'MX-100', 'FICTIF-SN-0001', ${site?.organization_id ?? null}, ${site?.id ?? null}, 'haute', current_date - 400)
      RETURNING id`;
    await tx`INSERT INTO equipment (tenant_id, designation, family, manufacturer, model, serial_number, organization_id, site_id)
      VALUES (${demo}, '[FICTIF] Pousse-seringue', 'Perfusion', '[FICTIF] FabriDémo', 'PS-20', 'FICTIF-SN-0002', ${site?.organization_id ?? null}, ${site?.id ?? null})`;
    await tx`INSERT INTO maintenance_plans (tenant_id, equipment_id, label, periodicity_months, next_due_on)
      VALUES (${demo}, ${eq!.id}, '[FICTIF] Maintenance préventive annuelle', 12, current_date + 20)`;
  }
});
await sql.end();
console.log(`Seed fictif appliqué. Comptes *@exemple.test, mot de passe : ${PASSWORD}`);
