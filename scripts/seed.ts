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

  // Business fictif (idempotent : uniquement si le tenant n'a aucune opportunité)
  const [{ no }] = (await tx`SELECT count(*)::int AS no FROM opportunities WHERE tenant_id = ${demo}`) as unknown as [{ no: number }];
  if (no === 0) {
    const [cdp] = await tx`SELECT id FROM users WHERE email = 'cdp@exemple.test'`;
    await tx`SELECT set_config('app.user_id', ${cdp!.id}, true), set_config('app.tenant_id', ${demo}, true)`;
    const [ent] = await tx`SELECT id FROM legal_entities WHERE tenant_id = ${demo} AND code = 'DEMO-DJ'`;
    const [hosp] = await tx`SELECT id FROM organizations WHERE tenant_id = ${demo} AND name = '[FICTIF] Hôpital Général de Démo'`;
    const [min] = await tx`SELECT id FROM organizations WHERE tenant_id = ${demo} AND name = '[FICTIF] Ministère de la Santé Démo'`;
    const [supA] = await tx`SELECT id FROM organizations WHERE tenant_id = ${demo} AND name = '[FICTIF] Fournisseur Médical Démo'`;
    const [supB] = await tx`INSERT INTO organizations (tenant_id, name, kinds, country, city) VALUES (${demo}, '[FICTIF] Équipements Santé Export', ${["fournisseur", "fabricant"]}, 'AE', 'Dubaï') RETURNING id`;
    const code = (await tx`SELECT app.next_code('OPP') AS c`)[0]!.c as string;
    const [opp] = await tx`INSERT INTO opportunities (tenant_id, code, title, legal_entity_id, client_org_id, country, source, project_type, owner_id,
        estimated_amount, currency, probability, expected_decision_date, next_action, next_action_date, description)
      VALUES (${demo}, ${code}, '[FICTIF] Équipement du service d''urgences', ${ent!.id}, ${hosp?.id ?? null}, 'DJ', 'appel_offres', 'installation', ${cdp!.id},
        45000000, 'DJF', 40, current_date + 45, 'Relancer le fournisseur B pour son devis', current_date + 2,
        'Données fictives de démonstration.') RETURNING id`;
    await tx`SELECT set_config('app.reason', 'Financement confirmé, références similaires', true)`;
    for (const s of ["qualifie", "go_nogo", "consultation"]) await tx`UPDATE opportunities SET stage = ${s} WHERE id = ${opp!.id}`;
    await tx`INSERT INTO tenders (tenant_id, opportunity_id, reference, source_url, buyer_org_id, country, object, funding, criteria, deadline_date, deadline_time, eligibility)
      VALUES (${demo}, ${opp!.id}, 'AO-DEMO-2026-07', 'https://appels-offres.exemple.test/ao-demo-2026-07', ${min?.id ?? null}, 'DJ',
        '[FICTIF] Fourniture, installation et formation : équipements des urgences', 'Bailleur fictif', 'Prix 60 %, technique 40 %', current_date + 12, '12:00', 'eligible')`;
    const [rfq] = await tx`INSERT INTO rfqs (tenant_id, opportunity_id, title, lot, due_date, status) VALUES (${demo}, ${opp!.id}, 'Monitoring et ECG', 'Lot 1', current_date + 5, 'envoyee') RETURNING id`;
    await tx`INSERT INTO requirements (tenant_id, opportunity_id, rfq_id, line_no, reference, designation, quantity, unit) VALUES
      (${demo}, ${opp!.id}, ${rfq!.id}, 1, 'ECG-12', 'Électrocardiographe 12 pistes', 2, 'u'),
      (${demo}, ${opp!.id}, ${rfq!.id}, 2, NULL, 'Moniteur multiparamétrique adulte', 6, 'u'),
      (${demo}, ${opp!.id}, ${rfq!.id}, 3, NULL, 'Chariot d''urgence', 2, 'u')`;
    await tx`INSERT INTO rfq_suppliers (tenant_id, opportunity_id, rfq_id, supplier_org_id, status, sent_on) VALUES
      (${demo}, ${opp!.id}, ${rfq!.id}, ${supA!.id}, 'repondu', current_date - 10),
      (${demo}, ${opp!.id}, ${rfq!.id}, ${supB!.id}, 'envoyee', current_date - 10)`;
    const [qa] = await tx`INSERT INTO supplier_quotes (tenant_id, opportunity_id, rfq_id, supplier_org_id, reference, currency, fx_rate, fx_date, fx_source,
        incoterm, payment_terms, delivery_weeks, warranty_months, training_included, freight_amount, customs_rate_pct, conformity)
      VALUES (${demo}, ${opp!.id}, ${rfq!.id}, ${supA!.id}, 'D-FICTIF-001', 'EUR', 196, current_date - 10, 'Taux fictif de démonstration',
        'CIP Djibouti', '30 % commande, 70 % livraison', 8, 24, true, 1800, 5, 'conforme') RETURNING id`;
    await tx`INSERT INTO quote_lines (tenant_id, opportunity_id, quote_id, line_no, reference, designation, quantity, unit, unit_price) VALUES
      (${demo}, ${opp!.id}, ${qa!.id}, 1, 'ECG-12', 'ECG 12 dérivations avec chariot', 2, 'u', 4200),
      (${demo}, ${opp!.id}, ${qa!.id}, 2, 'MON-A', 'Moniteur multiparamètre adulte 12 pouces', 6, 'u', 3900),
      (${demo}, ${opp!.id}, ${qa!.id}, 3, 'OPT-CO2', 'Module capnographie (option)', 6, 'u', 850)`;
    await tx`UPDATE quote_lines SET is_option = true WHERE quote_id = ${qa!.id} AND line_no = 3`;
  }
});
await sql.end();
console.log(`Seed fictif appliqué. Comptes *@exemple.test, mot de passe : ${PASSWORD}`);
