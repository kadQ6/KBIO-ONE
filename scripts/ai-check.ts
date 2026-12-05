/**
 * Essai RÉEL de l'IA (API Anthropic, appels facturés) sur la base de DÉVELOPPEMENT/STAGING et l'espace démo [FICTIF].
 * Parcourt le vrai code : portes d'accès, journal ai_runs, synthèse de rapport (modèle simple), assistant à outils sous RLS
 * (modèle avancé), extraction structurée d'une note [FICTIF]. Aucune donnée réelle envoyée. Paramètres IA de l'espace restaurés à la fin.
 *   npx tsx --conditions=react-server scripts/ai-check.ts --yes        (ANTHROPIC_API_KEY requis ; coût typique < 0,30 USD)
 */
import "dotenv/config";
import postgres from "postgres";

if (!process.argv.includes("--yes")) { console.error("Appels facturés : relancer avec --yes pour confirmer."); process.exit(2); }
if (process.env.NODE_ENV === "production") { console.error("Refusé en production (utilise l'espace démo [FICTIF])."); process.exit(2); }
if (!process.env.ANTHROPIC_API_KEY) { console.error("ANTHROPIC_API_KEY absent."); process.exit(2); }
const FAKE = process.env.AI_CHECK_FAKE === "1"; // validation du script seulement (faux serveur local), résultat marqué SIMULATION
if (FAKE) console.log("SIMULATION : faux serveur local, aucun appel réel.");
if (process.env.ANTHROPIC_BASE_URL && !FAKE) { console.error("ANTHROPIC_BASE_URL défini : ce n'est pas un essai réel (retirer la variable)."); process.exit(2); }

const ai = await import("../src/lib/ai/features");
const reports = await import("../src/lib/reporting/load");
const inbox = await import("../src/lib/connectors/inbox-service");
const { withUser } = await import("../src/lib/db");
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });

const [ctxRow] = await sql`SELECT t.id AS tenant_id, u.id AS user_id, p.id AS project_id, a.id AS admin_id FROM tenants t
  JOIN memberships m ON m.tenant_id = t.id JOIN users u ON u.id = m.user_id AND u.email = 'cdp@exemple.test'
  JOIN users a ON a.email = 'admin@exemple.test' JOIN projects p ON p.tenant_id = t.id AND p.code = 'DEMO-DJ-2026-001' WHERE t.slug = 'demo-kbio'`;
if (!ctxRow) { console.error("Espace démo absent (npm run db:seed)."); process.exit(2); }
const ctx = { userId: String(ctxRow.user_id), tenantId: String(ctxRow.tenant_id) };
const admin = { userId: String(ctxRow.admin_id), tenantId: ctx.tenantId };
const since = new Date();

const before = await withUser(admin, async (tx) => (await tx`SELECT enabled, data_consent, monthly_token_limit FROM ai_settings WHERE tenant_id = ${ctx.tenantId}`)[0]);
const setAi = (consent: boolean, enabled: boolean, limit: number) => withUser(admin, (tx) => tx`
  INSERT INTO ai_settings (tenant_id, data_consent, enabled, monthly_token_limit) VALUES (${ctx.tenantId}, ${consent}, ${enabled}, ${limit})
  ON CONFLICT (tenant_id) DO UPDATE SET data_consent = EXCLUDED.data_consent, enabled = EXCLUDED.enabled, monthly_token_limit = EXCLUDED.monthly_token_limit`);
let failures = 0;
const show = (label: string, r: { ok: boolean; code?: string }, extra = "") => { if (!r.ok) failures++; console.log(`${r.ok ? "✔" : "✘"} ${label}${r.ok ? "" : ` — ${r.code}`}${extra}`); };
try {
  await setAi(true, false, 300_000); await setAi(true, true, 300_000);

  const repId = await withUser(ctx, (tx) => reports.generateReport(tx, ctx.tenantId, String(ctxRow.project_id),
    { start: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), end: new Date().toISOString().slice(0, 10) }));
  const s = await ai.summarizeReport(ctx, repId!);
  show("Synthèse de rapport (modèle simple)", s);

  const a = await ai.askAssistant({ ...ctx, role: "chef_projet" }, "Quels sont les risques critiques et les actions en retard du projet DEMO-DJ-2026-001 ? Propose une action prioritaire.");
  show("Assistant à outils (modèle avancé)", a, a.ok ? ` — ${a.sources.length} source(s), ${a.invalidCitations.length} citation(s) invalide(s), ${a.proposals.length} proposition(s) d'action` : "");
  if (a.ok) console.log(`  Réponse (extrait) : ${a.text.replace(/\s+/g, " ").slice(0, 300)}…`);

  const note = `[FICTIF] Facture FAC-${Date.now()} du Fournisseur Médical Démo pour le projet DEMO-DJ-2026-001 : 3 moniteurs, total HT 12 450,00 EUR, TVA 20 %, échéance 2027-01-15.`;
  const item = await withUser(ctx, async (tx) => inbox.ingestText(tx, ctx, note, await inbox.loadSuggestRefs(tx)));
  const e = await ai.extractInboxItem(ctx, String((item as { id: string }).id));
  show("Extraction structurée d'une note (modèle avancé)", e);
  if (e.ok) {
    const [x] = await withUser(ctx, (tx) => tx`SELECT ai_extraction FROM inbox_items WHERE id = ${(item as { id: string }).id}`);
    console.log(`  Extraction : ${JSON.stringify(x!.ai_extraction).slice(0, 300)}…`);
  }

  const runs = await withUser(ctx, (tx) => tx`SELECT purpose, model, status, input_tokens, output_tokens, cache_read_tokens, cost_usd, duration_ms, tool_calls, error
    FROM ai_runs WHERE created_at >= ${since} ORDER BY created_at`);
  console.log("\nJournal ai_runs :");
  let cost = 0;
  for (const r of runs) {
    cost += Number(r.cost_usd ?? 0);
    console.log(`  ${r.purpose} · ${r.model} · ${r.status} · in ${r.input_tokens} / out ${r.output_tokens} / cache ${r.cache_read_tokens} · ${r.tool_calls} outil(s) · ${r.duration_ms} ms · ${r.cost_usd ?? "?"} USD${r.error ? ` · ${r.error}` : ""}`);
  }
  console.log(`Coût estimé total : ${cost.toFixed(4)} USD`);
} finally {
  if (before) await setAi(Boolean(before.data_consent), false, Number(before.monthly_token_limit)).then(() => before.enabled && setAi(Boolean(before.data_consent), true, Number(before.monthly_token_limit)));
  else await setAi(false, false, 2_000_000);
  await sql.end();
}
process.exit(failures ? 1 : 0);
