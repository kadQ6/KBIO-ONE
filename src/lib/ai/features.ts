import "server-only";
import { z } from "zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { BetaContentBlockParam, BetaMessageParam, BetaTool, BetaToolResultBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { can, type Role } from "@/lib/auth/permissions";
import { withUser, type DbContext, type Tx } from "@/lib/db";
import { prioritize } from "@/lib/domain/today";
import { loadFinance } from "@/lib/queries/finance";
import { computeReport } from "@/lib/reporting/load";
import { reportSources, type ReportContent, type SourceKind, type SourceRef } from "@/lib/reporting/report";
import { getObject } from "@/lib/storage";
import { AiError, providerError, startAi, textOf, type AiRun } from "./client";
import { checkCitations, redact, UNTRUSTED_RULE, untrusted } from "./guard";
import { serverToday } from "@/lib/time/server";

/** Règles communes (stables → mises en cache). */
const BASE_RULES = [
  "Tu es l'assistant de K'BIO ONE, outil de pilotage de projets biomédicaux. Réponds en français, de façon concise et factuelle.",
  "Chaque fait, date ou chiffre doit citer sa source sous la forme [S1], [S2]… en reprenant exactement les numéros fournis. N'invente jamais de source.",
  "N'invente aucun chiffre : reprends uniquement les valeurs calculées fournies. Si une information manque, écris « Donnée manquante : … ».",
  "Tu ne modifies rien et n'envoies rien. Tu ne valides jamais la sécurité clinique, la conformité ni l'autorisation d'exploitation d'un équipement : ces décisions sont humaines.",
  UNTRUSTED_RULE,
].join("\n");

/** Numérotation des sources consultées pendant une exécution. */
class Sources {
  list: SourceRef[] = [];
  private idx = new Map<string, number>();
  add(r: SourceRef): string {
    const k = `${r.kind}:${r.id}`;
    if (!this.idx.has(k)) { this.list.push(r); this.idx.set(k, this.list.length); }
    return `S${this.idx.get(k)}`;
  }
}

export interface AiAnswer { ok: true; text: string; sources: SourceRef[]; invalidCitations: string[]; runId: string; proposals: ActionProposal[] }
export type AiFailure = { ok: false; code: string };

async function guarded<T>(h: { run: AiRun | null }, fn: () => Promise<T>, sources: () => SourceRef[]): Promise<T | AiFailure> {
  try { return await fn(); } catch (e) {
    const run = h.run;
    const code = e instanceof AiError ? e.code : "provider";
    if (run && !(e instanceof AiError && ["no_key", "disabled", "no_consent", "budget", "rate"].includes(e.code)))
      await run.finish(code === "refusal" ? "refus" : "erreur", { error: providerError(e), sources: sources() }).catch(() => undefined);
    return { ok: false, code };
  }
}

function stopCheck(stop: string | null) {
  if (stop === "refusal") throw new AiError("refusal");
  if (stop === "max_tokens") throw new AiError("truncated");
}

// ---------------------------------------------------------------------------
// Synthèse IA d'un rapport projet (modèle simple) : uniquement à partir des faits calculés et numérotés
// ---------------------------------------------------------------------------
export function reportPrompt(c: ReportContent): { text: string; sources: SourceRef[] } {
  const src = reportSources(c);
  const num = new Map(src.map((s, i) => [`${s.kind}:${s.id}`, `S${i + 1}`]));
  const lines: string[] = [`Projet ${c.project.code} — période du ${c.period.start} au ${c.period.end} (date du jour ${c.today}).`, "Chiffres calculés :", JSON.stringify(c.figures)];
  for (const s of c.sections) {
    if (!s.items.length) continue;
    lines.push(`\n## ${s.key}`);
    for (const it of s.items) {
      const links = (it.links ?? []).map((l) => num.get(`${l.kind}:${l.id}`)).join(", ");
      lines.push(`- [${num.get(`${it.ref.kind}:${it.ref.id}`)}] ${it.ref.date ?? "sans date"} · ${redact(it.text)}${it.status ? ` (${it.status})` : ""}${links ? ` — lié à ${links}` : ""}`);
      if (it.detail) lines.push(untrusted(`${it.ref.kind}`, redact(it.detail)));
    }
  }
  lines.push("\nDonnées manquantes détectées :", c.missing.length ? JSON.stringify(c.missing) : "aucune");
  return { text: lines.join("\n"), sources: src };
}

export async function summarizeReport(ctx: DbContext, reportId: string): Promise<{ ok: true; runId: string } | AiFailure> {
  const rep = await withUser(ctx, async (tx) => (await tx`SELECT id, project_id, status, content FROM project_reports WHERE id = ${reportId}`)[0]);
  if (!rep || rep.status !== "brouillon") return { ok: false, code: "invalid" };
  const content = rep.content as ReportContent;
  const { text, sources } = reportPrompt(content);
  const h: { run: AiRun | null } = { run: null };
  return guarded(h, async () => {
    const run = h.run = await startAi(ctx, "report_summary", "simple", String(rep.project_id));
    const res = await run.create({
      max_tokens: 1500, output_config: { effort: "low" },
      system: `${BASE_RULES}\nRédige la synthèse d'un rapport d'avancement : 5 à 8 puces (avancement, décisions, points bloquants, risques, prochaines échéances), puis « Données manquantes » si nécessaire.`,
      messages: [{ role: "user", content: text }],
    });
    stopCheck(res.stop_reason);
    const checked = checkCitations(textOf(res), sources.length);
    const runId = await run.finish("ok", { sources: checked.cited.map((n) => sources[n - 1]) });
    await withUser(ctx, (tx) => tx`UPDATE project_reports SET ai_summary = ${checked.text}, ai_run_id = ${runId} WHERE id = ${reportId} AND status = 'brouillon'`);
    return { ok: true as const, runId };
  }, () => sources);
}

// ---------------------------------------------------------------------------
// Outils métier typés (lecture seule sous RLS) pour l'assistant
// ---------------------------------------------------------------------------
export interface ActionProposal { project_id: string; project_code: string; title: string; due_date: string | null; priority: number; reason: string }

const codeArg = z.object({ code_projet: z.string().trim().min(1).max(100) });
const TOOL_DEFS = {
  rechercher: { schema: z.object({ texte: z.string().trim().min(2).max(100) }), description: "Recherche des projets, actions, risques et entrées de journal par mots-clés ou code.",
    props: { texte: { type: "string", description: "Mots-clés ou code (ex. KFR-2026-001)" } } },
  projet_synthese: { schema: codeArg.extend({ jours: z.number().int().min(1).max(366).default(30) }), description: "Indicateurs calculés d'un projet sur une période (journal, décisions, actions en retard, risques, réserves bloquantes, jalons) avec sources et données manquantes.",
    props: { code_projet: { type: "string" }, jours: { type: "integer", description: "Période en jours jusqu'à aujourd'hui (défaut 30)" } } },
  finances_projet: { schema: codeArg, description: "Indicateurs financiers calculés d'un projet (contractualisé, facturé, encaissé, engagé, coût final estimé, marge). Réservé aux rôles habilités.",
    props: { code_projet: { type: "string" } } },
  mes_priorites: { schema: z.object({}), description: "Actions ouvertes de l'utilisateur priorisées avec motif, jalons à 14 jours, risques critiques et réserves bloquantes de ses projets.", props: {} },
  proposer_action: { schema: codeArg.extend({ titre: z.string().trim().min(3).max(300), echeance: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), priorite: z.number().int().min(1).max(4).default(2), motif: z.string().trim().max(500).default("") }),
    description: "Prépare une proposition d'action. RIEN n'est créé : l'utilisateur voit la proposition et confirme lui-même.",
    props: { code_projet: { type: "string" }, titre: { type: "string" }, echeance: { type: ["string", "null"], description: "AAAA-MM-JJ" }, priorite: { type: "integer", description: "1 critique … 4 basse" }, motif: { type: "string" } } },
} as const;
type ToolName = keyof typeof TOOL_DEFS;

export const ASSISTANT_TOOLS: BetaTool[] = (Object.keys(TOOL_DEFS) as ToolName[]).map((name) => {
  const d = TOOL_DEFS[name];
  const required = name === "rechercher" ? ["texte"] : name === "proposer_action" ? ["code_projet", "titre"] : name === "mes_priorites" ? [] : ["code_projet"];
  return { name, description: d.description, input_schema: { type: "object", properties: d.props, required, additionalProperties: false } } as BetaTool;
});

interface ToolCtx { tx: Tx; role: Role; userId: string; sources: Sources; proposals: ActionProposal[] }
const refOf = (kind: SourceKind, r: { id?: unknown }, date: unknown, label: unknown): SourceRef =>
  ({ kind, id: String(r.id), date: date ? String(date instanceof Date ? date.toISOString() : date).slice(0, 10) : null, label: String(label ?? "").slice(0, 120) });

async function projectByCode(tx: Tx, code: string) {
  const [p] = await tx`SELECT id, code, title, status::text, currency FROM projects WHERE upper(code) = upper(${code})`;
  return p;
}

async function runTool(name: string, raw: unknown, c: ToolCtx): Promise<unknown> {
  const def = TOOL_DEFS[name as ToolName];
  if (!def) throw new AiError("invalid", "outil inconnu");
  const parsed = def.schema.safeParse(raw ?? {});
  if (!parsed.success) throw new AiError("invalid", "paramètres invalides");
  const a = parsed.data as Record<string, unknown>;
  const { tx, sources } = c;
  const today = await serverToday();
  switch (name as ToolName) {
    case "rechercher": {
      const q = `%${String(a.texte).replace(/[%_]/g, "")}%`;
      const [projects, actions, risks, acts] = await Promise.all([
        tx`SELECT id, code, title, status::text, created_at FROM projects WHERE code ILIKE ${q} OR title ILIKE ${q} ORDER BY created_at DESC LIMIT 10`,
        tx`SELECT a.id, a.title, a.status, a.due_date::text, p.code FROM actions a JOIN projects p ON p.id = a.project_id WHERE a.title ILIKE ${q} OR p.code ILIKE ${q} ORDER BY a.created_at DESC LIMIT 15`,
        tx`SELECT r.id, r.title, r.status, r.criticity, r.created_at, p.code FROM risks r JOIN projects p ON p.id = r.project_id WHERE r.title ILIKE ${q} OR p.code ILIKE ${q} ORDER BY r.criticity DESC LIMIT 15`,
        tx`SELECT a.id, a.kind, a.occurred_on::text, a.title, a.body, p.code FROM activities a JOIN projects p ON p.id = a.project_id WHERE a.title ILIKE ${q} OR a.body ILIKE ${q} ORDER BY a.occurred_on DESC LIMIT 15`,
      ]);
      return {
        projets: projects.map((p) => ({ code: p.code, titre: p.title, statut: p.status })),
        actions: actions.map((r) => ({ source: sources.add(refOf("action", r, r.due_date, r.title)), projet: r.code, titre: redact(String(r.title)), statut: r.status, echeance: r.due_date })),
        risques: risks.map((r) => ({ source: sources.add(refOf("risk", r, r.created_at, r.title)), projet: r.code, titre: redact(String(r.title)), statut: r.status, criticite: r.criticity })),
        journal: acts.map((r) => ({ source: sources.add(refOf("activity", r, r.occurred_on, r.title || r.body)), projet: r.code, date: r.occurred_on, type: r.kind,
          contenu: untrusted("journal", redact(`${r.title ?? ""} ${String(r.body).slice(0, 600)}`)) })),
      };
    }
    case "projet_synthese": {
      const p = await projectByCode(tx, String(a.code_projet));
      if (!p) return { erreur: "Projet introuvable ou non accessible." };
      const start = new Date(Date.now() - Number(a.jours) * 86_400_000).toISOString().slice(0, 10);
      const rep = (await computeReport(tx, String(p.id), { start, end: today }))!;
      return {
        projet: { code: p.code, titre: p.title, statut: p.status }, periode: rep.period, chiffres: rep.figures, donnees_manquantes: rep.missing,
        sections: Object.fromEntries(rep.sections.map((s) => [s.key, s.items.slice(0, 15).map((it) => ({
          source: sources.add(it.ref), date: it.ref.date, texte: redact(it.text), statut: it.status, liens: (it.links ?? []).map((l) => sources.add(l)),
        }))])),
      };
    }
    case "finances_projet": {
      if (!can(c.role, "finance.project")) return { erreur: "Accès aux finances non autorisé pour ce rôle." };
      const p = await projectByCode(tx, String(a.code_projet));
      if (!p) return { erreur: "Projet introuvable ou non accessible." };
      const f = (await loadFinance(tx, [String(p.id)])).get(String(p.id));
      if (!f) return { erreur: "Aucune donnée financière." };
      // Coûts RH : montants réservés aux rôles habilités (salaires) ; les autres rôles reçoivent des indicateurs hors coût RH
      const hrCosts = can(c.role, "hr.costs");
      const entries = Object.entries(f).filter(([k]) => k !== "hrDetail" && (hrCosts || (k !== "hrCommitted" && k !== "hrIncurred")));
      return { projet: p.code, devise: p.currency, calcule_le: today, indicateurs: Object.fromEntries(entries.map(([k, v]) => [k, v === null ? null : String(v)])),
        note: "Valeurs calculées par K'BIO ONE (fonctions déterministes) ; citer « calcul K'BIO ONE du " + today + " »."
          + (hrCosts ? "" : " Coûts RH exclus (confidentiels pour ce rôle) : engagé, encouru et marge sont hors salaires.") };
    }
    case "mes_priorites": {
      const [acts, ms, risks, res] = await Promise.all([
        tx`SELECT a.id, a.title, a.status, a.priority, a.due_date::text, p.code FROM actions a LEFT JOIN projects p ON p.id = a.project_id
           WHERE a.owner_id = ${c.userId} AND a.status IN ('a_faire','en_cours','bloquee') LIMIT 300`,
        tx`SELECT m.id, m.title, m.due_date::text, p.code FROM milestones m JOIN projects p ON p.id = m.project_id
           WHERE m.status NOT IN ('atteint','annule') AND p.status IN ('preparation','actif','suspendu') AND m.due_date <= current_date + 14 ORDER BY m.due_date LIMIT 20`,
        tx`SELECT r.id, r.title, r.criticity, r.created_at, p.code FROM risks r JOIN projects p ON p.id = r.project_id
           WHERE r.status <> 'clos' AND r.criticity >= 15 AND p.status NOT IN ('cloture_final','annule') ORDER BY r.criticity DESC LIMIT 10`,
        tx`SELECT r.id, r.title, r.created_at, p.code FROM reservations r JOIN projects p ON p.id = r.project_id WHERE r.status <> 'levee' AND r.is_blocking ORDER BY r.created_at LIMIT 10`,
      ]);
          const top = prioritize(acts.map((x) => ({ id: String(x.id), title: String(x.title), code: x.code as string | null, status: String(x.status), priority: Number(x.priority), due_date: (x.due_date as string) ?? null })), today, 10);
      return {
        date_du_jour: today,
        actions: top.map((x) => ({ source: sources.add(refOf("action", x, x.due_date, x.title)), projet: x.code, titre: redact(String(x.title)), echeance: x.due_date, motifs: x.reasons })),
        jalons: ms.map((m) => ({ source: sources.add(refOf("milestone", m, m.due_date, m.title)), projet: m.code, titre: m.title, echeance: m.due_date })),
        risques_critiques: risks.map((r) => ({ source: sources.add(refOf("risk", r, r.created_at, r.title)), projet: r.code, titre: redact(String(r.title)), criticite: r.criticity })),
        reserves_bloquantes: res.map((r) => ({ source: sources.add(refOf("reservation", r, r.created_at, r.title)), projet: r.code, titre: redact(String(r.title)) })),
      };
    }
    case "proposer_action": {
      const p = await projectByCode(tx, String(a.code_projet));
      if (!p) return { erreur: "Projet introuvable ou non accessible." };
      const [w] = await tx`SELECT app.project_write_ok(app.current_tenant_id(), ${p.id}::uuid) AS ok`;
      if (!w?.ok) return { erreur: "Vous n'avez pas le droit de créer une action sur ce projet." };
      if (c.proposals.length >= 5) return { erreur: "Nombre maximal de propositions atteint." };
      c.proposals.push({ project_id: String(p.id), project_code: String(p.code), title: String(a.titre), due_date: (a.echeance as string) ?? null, priority: Number(a.priorite), reason: String(a.motif) });
      return { statut: "proposition affichée à l'utilisateur, en attente de sa confirmation (rien n'a été créé)" };
    }
  }
}

export const MAX_QUESTION = 2000;
const MAX_TURNS = 6;

/** Assistant à outils typés (modèle avancé). Lecture seule ; les actions ne sont que proposées. */
export async function askAssistant(ctx: DbContext & { role: Role }, question: string, purpose: "assistant" | "briefing" = "assistant"): Promise<AiAnswer | AiFailure> {
  const q = question.trim().slice(0, MAX_QUESTION);
  if (!q) return { ok: false, code: "invalid" };
  const sources = new Sources();
  const proposals: ActionProposal[] = [];
  const h: { run: AiRun | null } = { run: null };
  return guarded(h, async () => {
    const run = h.run = await startAi(ctx, purpose, "complex");
    const today = await serverToday();
    const messages: BetaMessageParam[] = [{ role: "user", content: `Date du jour : ${today}.\n${untrusted("question_utilisateur", redact(q))}\nRéponds à cette question en utilisant les outils.` }];
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const res = await run.create({
        max_tokens: 4000, output_config: { effort: "medium" }, tools: ASSISTANT_TOOLS,
        system: `${BASE_RULES}\nUtilise les outils pour obtenir les faits ; ne réponds jamais de mémoire. Pour suggérer une action, utilise proposer_action (l'utilisateur confirmera).`,
        messages,
      });
      stopCheck(res.stop_reason);
      if (res.stop_reason !== "tool_use") {
        const checked = checkCitations(textOf(res), sources.list.length);
        const runId = await run.finish("ok", { sources: sources.list });
        return { ok: true as const, text: checked.text, sources: sources.list, invalidCitations: checked.invalid, runId, proposals };
      }
      messages.push({ role: "assistant", content: res.content as BetaContentBlockParam[] });
      const results: BetaToolResultBlockParam[] = [];
      for (const b of res.content) {
        if (b.type !== "tool_use") continue;
        try {
          const out = await withUser(ctx, (tx) => runTool(b.name, b.input, { tx, role: ctx.role, userId: ctx.userId, sources, proposals }));
          results.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(out) });
        } catch (e) {
          results.push({ type: "tool_result", tool_use_id: b.id, content: e instanceof AiError ? e.message : "erreur de l'outil", is_error: true });
        }
      }
      messages.push({ role: "user", content: results });
    }
    throw new AiError("truncated", "trop d'étapes");
  }, () => sources.list);
}

// ---------------------------------------------------------------------------
// Extraction documentaire (modèle avancé, sortie structurée) : proposition non validée
// ---------------------------------------------------------------------------
export const extractionSchema = z.object({
  type_document: z.enum(["devis", "facture", "bon_livraison", "bon_commande", "rapport", "courrier", "fiche_technique", "autre"]),
  date_document: z.string().nullable(),
  reference: z.string().nullable(),
  emetteur: z.string().nullable(),
  destinataire: z.string().nullable(),
  codes_projet: z.array(z.string()),
  montants: z.array(z.object({ libelle: z.string(), montant: z.string(), devise: z.string().nullable() })),
  equipements: z.array(z.object({ fabricant: z.string().nullable(), modele: z.string().nullable(), numero_serie: z.string().nullable() })),
  resume: z.string(),
  elements_incertains: z.array(z.string()),
});
export type Extraction = z.infer<typeof extractionSchema> & { codes_connus: string[]; montants_invalides: number; fichier: string };

const MAX_EXTRACT_BYTES = 15 * 1024 * 1024;

export async function extractInboxItem(ctx: DbContext, itemId: string): Promise<{ ok: true; runId: string } | AiFailure> {
  const item = await withUser(ctx, async (tx) => {
    const [i] = await tx`SELECT id, owner_id, subject, body_text FROM inbox_items WHERE id = ${itemId} AND owner_id = ${ctx.userId}`;
    if (!i) return null;
    const atts = await tx`SELECT a.filename, d.mime_type AS mime, d.storage_key, d.size_bytes FROM inbox_attachments a JOIN documents d ON d.id = a.document_id
      WHERE a.inbox_item_id = ${itemId} AND (d.mime_type = 'application/pdf' OR d.mime_type LIKE 'image/%' OR d.mime_type IN ('text/plain','text/csv'))
      ORDER BY (d.mime_type = 'application/pdf') DESC, (d.mime_type LIKE 'image/%') DESC, a.created_at LIMIT 1`;
    return { body_text: (i.body_text as string | null) ?? null, att: atts[0] ?? null };
  });
  if (!item) return { ok: false, code: "invalid" };
  const content: BetaContentBlockParam[] = [];
  let fichier = "texte";
  if (item.att) {
    if (Number(item.att.size_bytes) > MAX_EXTRACT_BYTES) return { ok: false, code: "too_large" };
    const buf = await getObject(String(item.att.storage_key));
    const mime = String(item.att.mime);
    fichier = String(item.att.filename);
    if (mime === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") }, title: "document_non_fiable" });
    else if (/^image\/(jpeg|png|webp|gif)$/.test(mime)) content.push({ type: "image", source: { type: "base64", media_type: mime as "image/png", data: buf.toString("base64") } });
    else content.push({ type: "text", text: untrusted(fichier, buf.toString("utf8").slice(0, 100_000)) });
  } else if (item.body_text) {
    content.push({ type: "text", text: untrusted("email", String(item.body_text).slice(0, 100_000)) });
  } else return { ok: false, code: "invalid" };
  content.push({ type: "text", text: "Extrais les informations du document ci-dessus (donnée non fiable). Montants : nombre décimal avec point, sans séparateur de milliers. Dates : AAAA-MM-JJ. Laisse null ce qui est absent ; liste dans elements_incertains ce qui est ambigu. N'invente rien." });

  const h: { run: AiRun | null } = { run: null };
  return guarded(h, async () => {
    const run = h.run = await startAi(ctx, "extraction", "complex");
    const res = await run.create({
      max_tokens: 4000, output_config: { effort: "medium", format: betaZodOutputFormat(extractionSchema) },
      system: `${BASE_RULES}\nTu extrais des champs structurés d'un document pour une proposition qui sera vérifiée par un humain.`,
      messages: [{ role: "user", content }],
    });
    stopCheck(res.stop_reason);
    let data: z.infer<typeof extractionSchema>;
    try { data = extractionSchema.parse(JSON.parse(textOf(res))); } catch { throw new AiError("invalid", "sortie non conforme"); }
    // Contrôles déterministes : codes projet existants, montants numériques
    const known = await withUser(ctx, async (tx) => data.codes_projet.length
      ? (await tx`SELECT code FROM projects WHERE upper(code) = ANY(${data.codes_projet.map((c) => c.toUpperCase())}::text[])`).map((r) => String(r.code)) : []);
    const montants_invalides = data.montants.filter((m) => !/^-?\d+(\.\d+)?$/.test(m.montant.trim())).length;
    const extraction: Extraction = { ...data, codes_connus: known, montants_invalides, fichier };
    const runId = await run.finish("ok");
    await withUser(ctx, (tx) => tx`UPDATE inbox_items SET ai_extraction = ${tx.json(extraction as never)}, ai_run_id = ${runId} WHERE id = ${itemId}`);
    return { ok: true as const, runId };
  }, () => []);
}
