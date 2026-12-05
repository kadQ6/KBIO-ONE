import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { withUser, type DbContext, type Tx } from "@/lib/db";
import { estimateCostUsd, modelFor, supportsFallback, type ModelTier } from "./guard";

/**
 * Accès au fournisseur IA (Anthropic Claude). Aucun appel sans : clé serveur configurée, IA activée pour
 * l'espace ET autorisation explicite d'envoi de données donnée par un administrateur, plafond mensuel non atteint.
 * Chaque appel (réussi, refusé, bloqué ou en erreur) est journalisé dans `ai_runs`.
 */
export type AiBlock = "no_key" | "disabled" | "no_consent" | "budget" | "rate";
export type AiPurpose = "assistant" | "briefing" | "report_summary" | "extraction";
export class AiError extends Error {
  constructor(public code: AiBlock | "refusal" | "provider" | "truncated" | "invalid", message?: string) { super(message ?? code); }
}

export interface AiSettings { enabled: boolean; data_consent: boolean; consent_at: string | null; consent_by: string | null; monthly_token_limit: number }
export const DEFAULT_AI_SETTINGS: AiSettings = { enabled: false, data_consent: false, consent_at: null, consent_by: null, monthly_token_limit: 2_000_000 };

export const hasAiKey = () => !!process.env.ANTHROPIC_API_KEY;

export async function loadAiSettings(tx: Tx): Promise<AiSettings> {
  const [s] = await tx`SELECT enabled, data_consent, consent_at::text, consent_by, monthly_token_limit FROM ai_settings WHERE tenant_id = app.current_tenant_id()`;
  return s ? (s as unknown as AiSettings) : DEFAULT_AI_SETTINGS;
}

export async function aiStatus(tx: Tx): Promise<{ ok: true; settings: AiSettings; used: number } | { ok: false; reason: AiBlock; settings: AiSettings; used: number }> {
  const settings = await loadAiSettings(tx);
  const [u] = await tx`SELECT app.ai_month_tokens(app.current_tenant_id())::bigint AS used`;
  const used = Number(u?.used ?? 0);
  if (!hasAiKey()) return { ok: false, reason: "no_key", settings, used };
  if (!settings.data_consent) return { ok: false, reason: "no_consent", settings, used };
  if (!settings.enabled) return { ok: false, reason: "disabled", settings, used };
  if (used >= settings.monthly_token_limit) return { ok: false, reason: "budget", settings, used };
  return { ok: true, settings, used };
}

/** Limite de débit par utilisateur (appels sur 10 minutes, `AI_RATE_LIMIT`, défaut 20). */
export async function aiRateOk(tx: Tx): Promise<boolean> {
  const limit = Number(process.env.AI_RATE_LIMIT) > 0 ? Number(process.env.AI_RATE_LIMIT) : 20;
  const [r] = await tx`SELECT count(*)::int AS n FROM ai_runs WHERE user_id = app.current_user_id() AND created_at > now() - interval '10 minutes'`;
  return Number(r?.n ?? 0) < limit;
}

let client: Anthropic | null = null;
function getClient(): Anthropic {
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL || undefined, maxRetries: 2, timeout: 120_000 });
  return client;
}

type Params = Omit<MessageCreateParamsNonStreaming, "model">;
export interface AiRun {
  model: string;
  create(params: Params): Promise<BetaMessage>;
  /** Journalise l'appel ; renvoie l'identifiant de l'entrée `ai_runs`. */
  finish(status: "ok" | "erreur" | "refus", opts?: { sources?: unknown[]; error?: string }): Promise<string>;
}

async function record(ctx: DbContext, v: { purpose: AiPurpose; projectId: string | null; model: string; status: string; usage: Usage; ms: number; tools: number; sources: unknown[]; error: string | null }) {
  return withUser({ ...ctx, source: "ai" }, async (tx) => {
    const [r] = await tx`INSERT INTO ai_runs (tenant_id, purpose, project_id, model, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        cost_usd, duration_ms, tool_calls, sources, error)
      VALUES (${ctx.tenantId}, ${v.purpose}, ${v.projectId}, ${v.model}, ${v.status}, ${v.usage.input_tokens}, ${v.usage.output_tokens}, ${v.usage.cache_read_input_tokens},
        ${v.usage.cache_creation_input_tokens}, ${String(estimateCostUsd(v.model, v.usage) ?? 0)}, ${v.ms}, ${v.tools}, ${tx.json(v.sources as never)}, ${v.error?.slice(0, 2000) ?? null})
      RETURNING id`;
    return String(r!.id);
  });
}
interface Usage { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

/** Ouvre une exécution IA après vérification des garde-fous ; un blocage est journalisé puis levé en `AiError`. */
export async function startAi(ctx: DbContext, purpose: AiPurpose, tier: ModelTier, projectId: string | null = null): Promise<AiRun> {
  const model = modelFor(tier);
  const [st, rateOk] = await withUser(ctx, async (tx) => [await aiStatus(tx), await aiRateOk(tx)] as const);
  const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  if (!st.ok) {
    if (st.reason === "budget") await record(ctx, { purpose, projectId, model, status: "bloque", usage: zero, ms: 0, tools: 0, sources: [], error: "plafond mensuel atteint" });
    throw new AiError(st.reason);
  }
  if (!rateOk) throw new AiError("rate");
  const usage = { ...zero };
  const t0 = Date.now();
  let tools = 0;
  return {
    model,
    async create(params) {
      const res = await getClient().beta.messages.create({
        model, ...params,
        cache_control: { type: "ephemeral" },
        ...(supportsFallback(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      });
      usage.input_tokens += res.usage.input_tokens;
      usage.output_tokens += res.usage.output_tokens;
      usage.cache_read_input_tokens += res.usage.cache_read_input_tokens ?? 0;
      usage.cache_creation_input_tokens += res.usage.cache_creation_input_tokens ?? 0;
      tools += res.content.filter((b) => b.type === "tool_use").length;
      return res;
    },
    finish(status, opts) {
      return record(ctx, { purpose, projectId, model, status, usage, ms: Date.now() - t0, tools, sources: opts?.sources ?? [], error: opts?.error ?? null });
    },
  };
}

/** Message d'erreur fournisseur sûr (sans détail interne ni contenu). */
export function providerError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return "clé API refusée";
  if (e instanceof Anthropic.RateLimitError) return "limite de débit du fournisseur";
  if (e instanceof Anthropic.BadRequestError) return `requête refusée (${e.status})`;
  if (e instanceof Anthropic.APIError) return `erreur fournisseur ${e.status ?? ""}`.trim();
  if (e instanceof AiError) return e.code;
  return "erreur réseau ou inconnue";
}

export const textOf = (m: BetaMessage) => m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
