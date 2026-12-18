"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { extractPoDocument } from "@/lib/ai/po-extract";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { FINANCE_DOC_TYPES, PO_DOC_TYPES } from "@/lib/domain/po-documents";
import { addPoDocument, APPLY_CAPABILITY, APPLY_KIND, applyPoDocument } from "@/lib/purchases/po-documents";
import { mapError, type ActionState } from "./result";

/**
 * Pièces du dossier d'achat : dépôt → lecture (proposition IA, si activée) → vérification → application.
 * Factures et preuves de paiement : dépôt réservé aux profils qui voient les finances du projet ; application = droits finance.
 */
const uuid = z.uuid();
const docType = z.enum(PO_DOC_TYPES);

function refresh() {
  for (const p of ["/purchases", "/finance", "/biomedical", "/projects"]) revalidatePath(p, "layout");
}

export async function uploadPoDocumentAction(poId: string, form: FormData): Promise<ActionState> {
  try {
    const u = await requireCapability("purchases.edit");
    const type = docType.parse(form.get("doc_type"));
    if (FINANCE_DOC_TYPES.includes(type) && !can(u.role, "finance.project")) return { error: "errors.forbidden" };
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "poDocs.err.noFile" };
    const buf = Buffer.from(await file.arrayBuffer());
    const r = await dbAsCurrentUser((tx) => addPoDocument(tx, u, uuid.parse(poId), buf, file.name, type));
    refresh();
    return { ok: true, data: { id: r.id, duplicate: String(r.duplicate) } };
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === "PODOC_SIZE") return { error: "poDocs.err.size" };
    if (code === "PODOC_TYPE") return { error: "poDocs.err.type" };
    return mapError(e);
  }
}

/** Lecture du document par l'IA (si activée par un administrateur) : proposition enregistrée sur la pièce, rien d'autre. */
export async function extractPoDocumentAction(id: string): Promise<ActionState> {
  try {
    const u = await requireCapability("purchases.edit");
    const r = await extractPoDocument({ userId: u.userId, tenantId: u.tenantId }, uuid.parse(id));
    if (!r.ok) return { error: `poDocs.err.ai.${["no_key", "disabled", "no_consent", "budget", "rate", "too_large", "unsupported", "refusal"].includes(r.code) ? r.code : "generic"}` };
    refresh();
    return { ok: true };
  } catch (e) { return mapError(e); }
}

export async function setPoDocumentTypeAction(id: string, type: string): Promise<ActionState> {
  try {
    const u = await requireCapability("purchases.edit");
    const t = docType.parse(type);
    if (FINANCE_DOC_TYPES.includes(t) && !can(u.role, "finance.project")) return { error: "errors.forbidden" };
    const res = await dbAsCurrentUser((tx) => tx`UPDATE po_documents SET doc_type = ${t} WHERE id = ${uuid.parse(id)} AND status = 'a_verifier'`);
    if (res.count === 0) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) { return mapError(e); }
}

/** Classer sans traitement (ou remettre à vérifier) : aucune suppression, la pièce reste dans le dossier. */
export async function setPoDocumentIgnoredAction(id: string, ignored: boolean): Promise<ActionState> {
  try {
    await requireCapability("purchases.edit");
    const res = await dbAsCurrentUser((tx) => tx`UPDATE po_documents SET status = ${ignored ? "ignore" : "a_verifier"}
      WHERE id = ${uuid.parse(id)} AND status = ${ignored ? "a_verifier" : "ignore"}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) { return mapError(e); }
}

/** Validation humaine : écrit dans la table de référence (commande, Finances, réceptions) ce que l'utilisateur a relu. */
export async function applyPoDocumentAction(id: string, payload: unknown): Promise<ActionState> {
  try {
    const docId = uuid.parse(id);
    const u = await requireCapability("purchases.edit");
    const type = await dbAsCurrentUser(async (tx) => (await tx`SELECT doc_type FROM po_documents WHERE id = ${docId}`)[0]?.doc_type as string | undefined);
    if (!type) return { error: "errors.forbidden" };
    const cap = APPLY_CAPABILITY[APPLY_KIND[docType.parse(type)]];
    if (!can(u.role, cap)) return { error: "errors.forbidden" };
    const r = await dbAsCurrentUser((tx) => applyPoDocument(tx, u, docId, payload));
    refresh();
    return { ok: true, data: { href: r.href ?? "" } };
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === "PODOC_DONE") return { error: "poDocs.err.done" };
    if (code === "PODOC_LOCKED") return { error: "poDocs.err.locked" };
    if (code === "PODOC_NOT_SENT") return { error: "dossier.err.notSent" };
    if (e instanceof z.ZodError) return { error: "errors.validation" };
    return mapError(e);
  }
}
