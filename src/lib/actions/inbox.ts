"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { disconnectMail, ingestFile, ingestText, loadSuggestRefs, saveMailConnection, sendDraft, syncMail } from "@/lib/connectors/inbox-service";
import { secretKey } from "@/lib/crypto";
import { parseAddressList, suggest } from "@/lib/domain/inbox";
import { MAX_UPLOAD_BYTES } from "@/lib/storage";
import { mapError, type ActionState } from "./result";

const uuid = z.uuid();
const optId = z.uuid().nullish().or(z.literal("")).transform((v) => v || null);
const refresh = (...paths: string[]) => { revalidatePath("/inbox", "layout"); revalidatePath("/today"); for (const p of paths) revalidatePath(p); };
const ctxOf = (u: { userId: string; tenantId: string }) => ({ userId: u.userId, tenantId: u.tenantId });

/* ------------------------------------------------------------------ Connexion messagerie */

export async function saveMailConnectionAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const u = await requireCapability("inbox.use");
    if (!secretKey()) return { error: "inbox.err.noKey" };
    const o = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string")) as Record<string, string>;
    const password = o.password?.length ? o.password : null;
    const r = await saveMailConnection(ctxOf(u), o, password);
    refresh("/inbox/connection");
    return r.ok ? { ok: true, data: { messages: String(r.messages) } } : { error: `inbox.mailErr.${r.kind}` };
  } catch (e) {
    if (e instanceof z.ZodError) return { error: "errors.validation", fieldErrors: Object.fromEntries(e.issues.map((i) => [String(i.path[0]), i.message])) };
    return mapError(e);
  }
}

export async function syncMailAction(): Promise<ActionState> {
  try {
    const u = await requireCapability("inbox.use");
    const r = await syncMail(ctxOf(u));
    refresh("/inbox/connection");
    return r.ok ? { ok: true, data: Object.fromEntries(Object.entries(r.stats).map(([k, v]) => [k, String(v)])) } : { error: `inbox.mailErr.${r.kind}` };
  } catch (e) { return mapError(e); }
}

export async function disconnectMailAction(id: string): Promise<ActionState> {
  try {
    const u = await requireCapability("inbox.use");
    if (!(await disconnectMail(ctxOf(u), uuid.parse(id)))) return { error: "errors.forbidden" };
    refresh("/inbox/connection");
    return { ok: true };
  } catch (e) { return mapError(e); }
}

/* ------------------------------------------------------------------ Capture */

export async function uploadInboxAction(form: FormData): Promise<ActionState> {
  try {
    const u = await requireCapability("inbox.use");
    const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0).slice(0, 20);
    const text = String(form.get("text") ?? "").trim();
    if (!files.length && !text) return { error: "inbox.err.empty" };
    const out = { created: 0, duplicates: 0, skipped: 0, lastId: "" };
    await dbAsCurrentUser(async (tx) => {
      const refs = await loadSuggestRefs(tx);
      for (const f of files) {
        if (f.size > MAX_UPLOAD_BYTES) { out.skipped++; continue; }
        const r = await ingestFile(tx, ctxOf(u), Buffer.from(await f.arrayBuffer()), f.name, refs);
        if (r.status === "created") { out.created++; out.lastId = r.id; } else if (r.status === "duplicate") { out.duplicates++; out.lastId = r.id; } else out.skipped++;
      }
      if (text) {
        const r = await ingestText(tx, ctxOf(u), text.slice(0, 200_000), refs);
        if (r.status === "created") { out.created++; out.lastId = r.id; } else if (r.status === "duplicate") { out.duplicates++; out.lastId = r.id; }
      }
    });
    refresh();
    return { ok: true, data: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, String(v)])) };
  } catch (e) { return mapError(e); }
}

/* ------------------------------------------------------------------ Traitement */

const attachSchema = z.object({
  project_id: z.uuid(), organization_id: optId, contact_id: optId, equipment_id: optId,
  journal: z.union([z.literal("on"), z.literal("true"), z.literal(""), z.null(), z.undefined()]).transform((v) => v === "on" || v === "true"),
});

/** Validation humaine d'un rattachement (ou réaffectation) : élément → projet, entrée de journal sourcée, pièces liées à l'équipement. */
export async function attachInboxItemAction(id: string, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("inbox.use");
    const itemId = uuid.parse(id);
    const v = attachSchema.parse(Object.fromEntries(form.entries()));
    const projectId = await dbAsCurrentUser(async (tx, u) => {
      const [it] = await tx`SELECT * FROM inbox_items WHERE id = ${itemId} AND owner_id = ${u.userId}`;
      if (!it) throw new Error("introuvable");
      await tx`UPDATE inbox_items SET status = 'rattache', project_id = ${v.project_id}, organization_id = ${v.organization_id},
        contact_id = ${v.contact_id}, equipment_id = ${v.equipment_id} WHERE id = ${itemId}`;
      const atts = await tx`SELECT document_id, filename, is_original FROM inbox_attachments WHERE inbox_item_id = ${itemId}`;
      if (it.activity_id) {
        await tx`UPDATE activities SET project_id = ${v.project_id} WHERE id = ${it.activity_id}`;
      } else if (v.journal) {
        const aid = randomUUID();
        const files = atts.filter((a) => !a.is_original || it.source === "fichier").map((a) => a.filename).join(", ");
        const body = [
          it.source === "email" ? `De : ${it.sender ?? "?"} — ${new Date(String(it.received_at)).toISOString().slice(0, 10)}` : null,
          files ? `Pièces : ${files}` : null,
          it.body_text ? String(it.body_text).slice(0, 4000) : null,
          `Source : K'Inbox (${it.source})`,
        ].filter(Boolean).join("\n\n");
        await tx`INSERT INTO activities (id, tenant_id, project_id, kind, occurred_on, title, body)
          VALUES (${aid}, ${u.tenantId}, ${v.project_id}, ${it.source === "email" ? "email" : "document"},
                  ${new Date(String(it.received_at)).toISOString().slice(0, 10)}, ${String(it.subject ?? "").slice(0, 300) || null}, ${body.slice(0, 20000)})`;
        await tx`UPDATE inbox_items SET activity_id = ${aid} WHERE id = ${itemId}`;
      }
      if (v.equipment_id) {
        for (const a of atts.filter((x) => !x.is_original || it.source === "fichier")) {
          await tx`INSERT INTO equipment_documents (tenant_id, equipment_id, document_id, caption) VALUES (${u.tenantId}, ${v.equipment_id}, ${a.document_id}, ${String(a.filename).slice(0, 300)})
            ON CONFLICT (equipment_id, document_id) DO NOTHING`;
        }
      }
      return v.project_id;
    });
    refresh(`/inbox/${itemId}`, `/projects/${projectId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof Error && e.message === "introuvable") return { error: "errors.forbidden" };
    if (/Rattachement interdit/.test(String((e as Error)?.message))) return { error: "inbox.err.projectForbidden" };
    return mapError(e);
  }
}

export async function setInboxStatusAction(id: string, status: "ignore" | "a_traiter"): Promise<ActionState> {
  try {
    await requireCapability("inbox.use");
    const s = z.enum(["ignore", "a_traiter"]).parse(status);
    const n = await dbAsCurrentUser((tx, u) => tx`UPDATE inbox_items SET status = ${s} WHERE id = ${uuid.parse(id)} AND owner_id = ${u.userId} AND status <> 'rattache'`);
    if (n.count === 0) return { error: "errors.forbidden" };
    refresh(`/inbox/${id}`);
    return { ok: true };
  } catch (e) { return mapError(e); }
}

/** Retraitement : suggestions recalculées avec les référentiels actuels ; aucun doublon, aucun rattachement automatique. */
export async function reprocessInboxItemAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("inbox.use");
    await dbAsCurrentUser(async (tx, u) => {
      const [it] = await tx`SELECT subject, body_text, sender, suggestion FROM inbox_items WHERE id = ${uuid.parse(id)} AND owner_id = ${u.userId}`;
      if (!it) throw new Error("introuvable");
      const files = (await tx`SELECT filename FROM inbox_attachments WHERE inbox_item_id = ${id}`).map((a) => String(a.filename));
      const s = suggest({ subject: it.subject as string, body: it.body_text as string, sender: it.sender as string, filenames: files }, await loadSuggestRefs(tx));
      const prev = it.suggestion as Record<string, unknown>;
      await tx`UPDATE inbox_items SET suggestion = ${tx.json({ ...prev, ...s } as never)} WHERE id = ${id}`;
    });
    refresh(`/inbox/${id}`);
    return { ok: true };
  } catch (e) { return mapError(e); }
}

/* ------------------------------------------------------------------ Brouillons d'email */

const draftSchema = z.object({
  to: z.string().max(4000), cc: z.string().max(4000).nullish(), subject: z.string().trim().min(1).max(500), body: z.string().trim().min(1).max(50000),
  project_id: optId, inbox_item_id: optId, in_reply_to: z.string().max(1000).nullish().transform((v) => v || null),
});

export async function saveDraftAction(draftId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("inbox.use");
    const v = draftSchema.parse(Object.fromEntries(form.entries()));
    const to = parseAddressList(v.to), cc = parseAddressList(v.cc ?? "");
    if (!to.valid.length || to.invalid.length || cc.invalid.length) return { error: "inbox.err.addresses", fieldErrors: { to: [...to.invalid, ...cc.invalid].join(", ") || "required" } };
    const id = await dbAsCurrentUser(async (tx, u) => {
      if (draftId) {
        const n = await tx`UPDATE email_drafts SET to_addrs = ${to.valid}, cc_addrs = ${cc.valid}, subject = ${v.subject}, body = ${v.body}, project_id = ${v.project_id}
          WHERE id = ${uuid.parse(draftId)} AND status IN ('brouillon','echec')`;
        if (n.count === 0) throw new Error("introuvable");
        return draftId;
      }
      const nid = randomUUID();
      await tx`INSERT INTO email_drafts (id, tenant_id, project_id, inbox_item_id, to_addrs, cc_addrs, subject, body, in_reply_to)
        VALUES (${nid}, ${u.tenantId}, ${v.project_id}, ${v.inbox_item_id}, ${to.valid}, ${cc.valid}, ${v.subject}, ${v.body}, ${v.in_reply_to})`;
      return nid;
    });
    refresh(...(v.project_id ? [`/projects/${v.project_id}`] : []));
    return { ok: true, data: { id } };
  } catch (e) {
    if (e instanceof Error && e.message === "introuvable") return { error: "inbox.err.draftLocked" };
    return mapError(e);
  }
}

/** Envoi : appelé uniquement après confirmation explicite dans l'interface. */
export async function sendDraftAction(id: string): Promise<ActionState> {
  try {
    const u = await requireCapability("inbox.use");
    const r = await sendDraft(ctxOf(u), uuid.parse(id));
    refresh();
    return r.ok ? { ok: true } : { error: `inbox.mailErr.${r.kind}` };
  } catch (e) { return mapError(e); }
}

export async function deleteDraftAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("inbox.use");
    const n = await dbAsCurrentUser((tx) => tx`DELETE FROM email_drafts WHERE id = ${uuid.parse(id)} AND status IN ('brouillon','echec')`);
    if (n.count === 0) return { error: "inbox.err.draftLocked" };
    refresh();
    return { ok: true };
  } catch (e) { return mapError(e); }
}

export async function deleteExternalLinkAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("projects.view");
    const [r] = await dbAsCurrentUser((tx) => tx`DELETE FROM external_links WHERE id = ${uuid.parse(id)} RETURNING project_id`);
    if (!r) return { error: "errors.forbidden" };
    revalidatePath(`/projects/${r.project_id}`);
    return { ok: true };
  } catch (e) { return mapError(e); }
}
