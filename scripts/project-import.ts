/**
 * Crée un projet complet depuis une description JSON lue sur l'entrée standard (format : src/lib/ops/project-import.ts).
 *   npx tsx scripts/project-import.ts --as admin@domaine.fr [--dry-run] < projet.json
 * S'exécute sous l'identité de l'utilisateur indiqué (droits, RLS et audit de l'application). Les données du projet
 * restent hors dépôt (dépôt public) : fournir le JSON sur l'entrée standard.
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { runAsSystem, runAsUser } from "../src/lib/db/context";
import { importProject, ProjectImportError } from "../src/lib/ops/project-import";

const { values: a } = parseArgs({ options: { as: { type: "string" }, "dry-run": { type: "boolean", default: false } } });
const url = process.env.DATABASE_URL;
if (!url || !a.as) { console.error("Usage : --as email (DATABASE_URL requis)."); process.exit(2); }
const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const [m] = await runAsSystem(sql, (tx) => tx`SELECT u.id AS user_id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id
    WHERE u.email = ${a.as!} AND u.is_active AND m.is_active AND m.role IN ('admin','direction') ORDER BY m.created_at LIMIT 1`);
  if (!m) throw new ProjectImportError("utilisateur inconnu, inactif ou sans rôle admin/direction");
  const r = await runAsUser(sql, { userId: m.user_id, tenantId: m.tenant_id, source: "import" }, async (tx) => {
    const res = await importProject(tx, m.tenant_id, m.user_id, input);
    if (a["dry-run"]) throw Object.assign(new Error("dry-run"), { dry: res });
    return res;
  });
  console.log(`Projet ${r.code} créé : ${r.milestones} jalons, ${r.actions} actions, ${r.suppliers} fournisseurs.\n${process.env.APP_URL ?? ""}/projects/${r.projectId}`);
} catch (e) {
  const dry = (e as { dry?: { code: string } }).dry;
  if (dry) console.log(`Simulation OK (${dry.code}) : rien n'a été enregistré.`);
  else if (e instanceof ProjectImportError) { console.error(`Refus : ${e.message}`); process.exitCode = 1; }
  else if ((e as { name?: string }).name === "ZodError") { console.error("JSON invalide :", (e as { issues: { path: unknown[]; message: string }[] }).issues.map((i) => `${i.path.join(".")} (${i.message})`).join(", ")); process.exitCode = 2; }
  else { console.error("Échec :", (e as Error).message); process.exitCode = 1; }
} finally { await sql.end(); }
