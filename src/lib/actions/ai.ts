"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { askAssistant, extractInboxItem, summarizeReport, type ActionProposal, type AiAnswer } from "@/lib/ai/features";
import { dbAsCurrentUser, requireCapability, requireUser } from "@/lib/auth/session";
import { generateReport } from "@/lib/reporting/load";
import { mapError, type ActionState } from "./result";

const uuid = z.uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ctxOf = (u: { userId: string; tenantId: string }) => ({ userId: u.userId, tenantId: u.tenantId });
const fail = (code: string): ActionState => ({ error: `ai.err.${code}` });

/* ------------------------------------------------------------------ Paramètres (administrateur) */

const bool = z.unknown().optional().transform((v) => v === true || v === "true" || v === "on");
const settingsSchema = z.object({ data_consent: bool, enabled: bool, monthly_token_limit: z.coerce.number().int().min(0).max(100_000_000) });

export async function saveAiSettingsAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("settings.manage");
    const v = settingsSchema.parse(Object.fromEntries(form.entries()));
    if (v.enabled && !v.data_consent) return { error: "ai.err.consentRequired" };
    await dbAsCurrentUser((tx, u) => tx`
      INSERT INTO ai_settings (tenant_id, data_consent, enabled, monthly_token_limit) VALUES (${u.tenantId}, ${v.data_consent}, ${v.enabled}, ${v.monthly_token_limit})
      ON CONFLICT (tenant_id) DO UPDATE SET data_consent = EXCLUDED.data_consent, enabled = EXCLUDED.enabled, monthly_token_limit = EXCLUDED.monthly_token_limit`);
    revalidatePath("/settings/ai");
    revalidatePath("/assistant");
    return { ok: true };
  } catch (e) { return mapError(e); }
}

/* ------------------------------------------------------------------ Assistant / briefing */

export type AssistantResult = AiAnswer | { ok: false; error: string };
export async function askAssistantAction(question: string, purpose: "assistant" | "briefing" = "assistant"): Promise<AssistantResult> {
  try {
    const u = await requireUser();
    const q = purpose === "briefing" ? "Prépare mon briefing du jour : priorités, échéances, risques et points bloquants. Utilise mes_priorites." : z.string().trim().min(2).max(2000).parse(question);
    const r = await askAssistant({ ...ctxOf(u), role: u.role }, q, purpose);
    return r.ok ? r : { ok: false, error: `ai.err.${r.code}` };
  } catch (e) { return { ok: false, error: mapError(e)?.error ?? "errors.generic" }; }
}

/** Confirmation explicite d'une action proposée par l'assistant (création sous RLS, auditée). */
export async function applyProposalAction(p: ActionProposal): Promise<ActionState> {
  try {
    await requireUser();
    const v = z.object({ project_id: uuid, title: z.string().trim().min(1).max(300), due_date: isoDate.nullable(), priority: z.number().int().min(1).max(4), reason: z.string().max(500) }).parse(p);
    const id = await dbAsCurrentUser(async (tx, u) => {
      const [r] = await tx`INSERT INTO actions (tenant_id, project_id, title, description, due_date, priority, owner_id)
        VALUES (${u.tenantId}, ${v.project_id}, ${v.title}, ${v.reason ? `Proposée par l'assistant IA, confirmée par l'utilisateur. Motif : ${v.reason}` : "Proposée par l'assistant IA, confirmée par l'utilisateur."},
                ${v.due_date}, ${v.priority}, ${u.userId}) RETURNING id`;
      return String(r!.id);
    });
    revalidatePath("/today");
    revalidatePath(`/projects/${v.project_id}`);
    return { ok: true, data: { id } };
  } catch (e) { return mapError(e); }
}

/* ------------------------------------------------------------------ Rapports projet */

export async function generateReportAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireUser();
    const v = z.object({ project_id: uuid, period_start: isoDate, period_end: isoDate }).refine((x) => x.period_end >= x.period_start, { path: ["period_end"] })
      .parse(Object.fromEntries(form.entries()));
    const id = await dbAsCurrentUser((tx, u) => generateReport(tx, u.tenantId, v.project_id, { start: v.period_start, end: v.period_end }));
    if (!id) return { error: "errors.forbidden" };
    revalidatePath(`/projects/${v.project_id}`);
    return { ok: true, data: { id } };
  } catch (e) {
    if (e instanceof z.ZodError) return { error: "errors.validation" };
    return mapError(e);
  }
}

export async function summarizeReportAction(reportId: string): Promise<ActionState> {
  try {
    const u = await requireUser();
    const r = await summarizeReport(ctxOf(u), uuid.parse(reportId));
    revalidatePath("/projects", "layout");
    return r.ok ? { ok: true } : fail(r.code);
  } catch (e) { return mapError(e); }
}

export async function setReportStatusAction(reportId: string, action: "valider" | "supprimer"): Promise<ActionState> {
  try {
    await requireUser();
    const id = uuid.parse(reportId);
    const n = await dbAsCurrentUser(async (tx) => action === "valider"
      ? (await tx`UPDATE project_reports SET status = 'valide' WHERE id = ${id} AND status = 'brouillon' RETURNING id`).length
      : (await tx`DELETE FROM project_reports WHERE id = ${id} AND status = 'brouillon' RETURNING id`).length);
    revalidatePath("/projects", "layout");
    return n ? { ok: true } : { error: "errors.forbidden" };
  } catch (e) { return mapError(e); }
}

/* ------------------------------------------------------------------ Extraction Inbox */

export async function extractInboxAction(itemId: string): Promise<ActionState> {
  try {
    const u = await requireCapability("inbox.use");
    const r = await extractInboxItem(ctxOf(u), uuid.parse(itemId));
    revalidatePath(`/inbox/${itemId}`);
    return r.ok ? { ok: true } : fail(r.code);
  } catch (e) { return mapError(e); }
}
