/**
 * Amorçage du premier espace et de son administrateur (production ou staging). Voir docs/DEPLOYMENT.md.
 *   npx tsx scripts/bootstrap.ts --tenant-name "K'BIO" --slug kbio --entity-code KBIO-FR --entity-name "K'BIO Ingénierie" \
 *     --country FR --currency EUR --admin-email prenom.nom@domaine.fr [--invite-hours 24] [--allow-additional-tenant] [--dry-run]
 * Affiche un lien d'invitation à usage unique (à transmettre à l'administrateur par un canal sûr ; il choisit son mot de passe).
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { BootstrapError, bootstrapTenant } from "../src/lib/ops/bootstrap";

const { values: a } = parseArgs({ options: {
  "tenant-name": { type: "string" }, slug: { type: "string" }, "base-currency": { type: "string" },
  "entity-code": { type: "string" }, "entity-name": { type: "string" }, country: { type: "string" }, currency: { type: "string" },
  "admin-email": { type: "string" }, "invite-hours": { type: "string" },
  "allow-additional-tenant": { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false },
} });
const url = process.env.DATABASE_URL, appUrl = process.env.APP_URL;
if (!url || !appUrl) { console.error("DATABASE_URL et APP_URL requis."); process.exit(2); }
const production = process.env.NODE_ENV === "production" || /^https:/.test(appUrl);
const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const r = await sql.begin(async (tx) => {
    const res = await bootstrapTenant(tx as never, {
      tenantName: a["tenant-name"] ?? "", slug: a.slug ?? "", baseCurrency: a["base-currency"] ?? a.currency, entityCode: a["entity-code"] ?? "",
      entityName: a["entity-name"] ?? "", country: a.country ?? "", currency: a.currency ?? "", adminEmail: a["admin-email"] ?? "",
      inviteHours: a["invite-hours"], allowAdditionalTenant: a["allow-additional-tenant"], production,
    }, appUrl);
    if (a["dry-run"]) throw Object.assign(new Error("dry-run"), { dry: res });
    return res;
  });
  console.log(`Espace créé (${r.tenantId}).\nLien d'invitation administrateur (usage unique, valable ${r.expiresInHours} h) :\n${r.link}`);
} catch (e) {
  const dry = (e as { dry?: unknown }).dry;
  if (dry) console.log("Simulation OK : rien n'a été enregistré.");
  else if (e instanceof BootstrapError) { console.error(`Refus : ${e.message}`); process.exitCode = 1; }
  else if ((e as { name?: string }).name === "ZodError") { console.error("Paramètres invalides :", (e as { issues: { path: unknown[]; message: string }[] }).issues.map((i) => `${i.path.join(".")} (${i.message})`).join(", ")); process.exitCode = 2; }
  else { console.error("Échec :", (e as Error).message); process.exitCode = 1; }
} finally { await sql.end(); }
