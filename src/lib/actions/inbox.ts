"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { disconnectMail, ingestFile, ingestText, loadSuggestRefs, orgIdByName, saveMailConnection, sendDraft, syncMail } from "@/lib/connectors/inbox-service";
import { secretKey } from "@/lib/crypto";
import { INBOX_NEW, parseAddressList, suggest } from "@/lib/domain/inbox";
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

/* ------------------------------------------------------------------ Issues validées (2026-12-11) */
const optStr = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const reqStr = (max: number) => z.string().trim().min(1).max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optDay = day.nullish().or(z.literal("")).transform((v) => v || null);
const amount = z.string().trim().transform((v) => v.replace(/[\s  ]/g, "").replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d{1,2})?$/));
const optAmount = z.string().trim().nullish().transform((v) => (v ? v.replace(/[\s  ]/g, "").replace(",", ".") : null)).pipe(z.string().regex(/^\d+(\.\d{1,2})?$/).nullable());
const ccy = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
// 2026-12-19 : « + Nouveau… » (INBOX_NEW) ⇒ fournisseur, client ou opportunité créés à la validation depuis le nom saisi
const idOrNew = uuid.or(z.literal(INBOX_NEW));
const optIdOrNew = optId.or(z.literal(INBOX_NEW));
const needs = (field: string, newField: string) => (v: Record<string, unknown>, c: z.RefinementCtx) => {
  if (v[field] === INBOX_NEW && !v[newField]) c.addIssue({ code: "custom", path: [newField], message: "requis" });
};
const OUTCOME_SCHEMAS = {
  prospect: z.object({ title: reqStr(300), legal_entity_id: uuid, client_org_id: optIdOrNew, new_client_name: optStr(300), currency: ccy, estimated_amount: optAmount, deadline: optDay })
    .superRefine(needs("client_org_id", "new_client_name")),
  devis_fournisseur: z.object({ opportunity_id: idOrNew, new_opportunity_title: optStr(300), legal_entity_id: optId, supplier_org_id: idOrNew, new_supplier_name: optStr(300),
    currency: ccy, quote_ref: optStr(200), quote_date: optDay })
    .superRefine(needs("opportunity_id", "new_opportunity_title")).superRefine(needs("supplier_org_id", "new_supplier_name"))
    .superRefine((v, c) => { if (v.opportunity_id === INBOX_NEW && !v.legal_entity_id) c.addIssue({ code: "custom", path: ["legal_entity_id"], message: "requis" }); }),
  facture: z.object({ project_id: uuid, org_id: idOrNew, new_supplier_name: optStr(300), number: reqStr(100), issue_date: day, due_date: optDay, currency: ccy, amount_ht: amount, tax_amount: optAmount }).superRefine(needs("org_id", "new_supplier_name")),
  action_projet: z.object({ project_id: uuid, title: reqStr(300), due_date: optDay, priority: z.coerce.number().int().min(1).max(4) }),
  rapport_technique: z.object({ project_id: uuid, equipment_id: optId, title: reqStr(300) }),
  depense: z.object({ project_id: uuid, spent_on: day, category: z.enum(["transport", "hebergement", "repas", "materiel", "autre"]), label: reqStr(500), currency: ccy, amount_ttc: amount, tax_amount: optAmount }),
} as const;
const OUTCOME_CAPABILITY = { prospect: "business.edit", devis_fournisseur: "business.edit", facture: "finance.edit", action_projet: "inbox.attach", rapport_technique: "inbox.attach", depense: "finance.edit" } as const;
type Outcome = keyof typeof OUTCOME_SCHEMAS;

/**
 * Statut : « rattaché » pour l'action et le rapport (contenu du projet, droit d'écriture projet requis), « traité » sinon (la fiche vit dans son module).
 * Validation utilisateur d'une issue K'Inbox : crée la fiche dans le module concerné (opportunité, devis fournisseur, facture fournisseur
 * en brouillon, action, entrée de journal, note de frais soumise), rattache la pièce et marque l'élément traité. Droits : capacité du module + RLS.
 */
export async function convertInboxItemAction(id: string, outcome: string, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    const kind = z.enum(Object.keys(OUTCOME_SCHEMAS) as [Outcome, ...Outcome[]]).parse(outcome);
    await requireCapability(OUTCOME_CAPABILITY[kind]);
    const itemId = uuid.parse(id);
    const raw = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string"));
    const parsed = OUTCOME_SCHEMAS[kind].safeParse(raw);
    if (!parsed.success) return { error: "errors.validation", fieldErrors: Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])) };
    const token = uuid.parse(raw.client_token);
    const v = parsed.data as unknown as Record<"amount_ht" | "amount_ttc" | "category" | "client_org_id" | "currency" | "deadline" | "due_date" | "equipment_id" | "estimated_amount" | "issue_date" | "label" | "legal_entity_id" | "number" | "opportunity_id" | "org_id" | "priority" | "new_supplier_name" | "new_client_name" | "new_opportunity_title" | "project_id" | "quote_date" | "quote_ref" | "spent_on" | "supplier_org_id" | "tax_amount" | "title", string | number | null>;
    const out = await dbAsCurrentUser(async (tx, u) => {
      const [it] = await tx`SELECT * FROM inbox_items WHERE id = ${itemId} AND owner_id = ${u.userId} FOR UPDATE`;
      if (!it) throw new Error("introuvable");
      // Plusieurs traitements par élément, y compris du même type (audit 2026-12, 0052) : dédoublonnage par envoi (jeton du formulaire).
      // L'élément est verrouillé (FOR UPDATE) : un double clic voit le premier envoi et ne crée rien de plus ; la contrainte unique couvre le reste.
      const [dup] = await tx`SELECT 1 FROM inbox_outcomes WHERE inbox_item_id = ${itemId} AND client_token = ${token}`;
      if (dup) throw new Error("deja");
      const atts = await tx`SELECT a.document_id, a.filename, a.is_original, d.mime_type FROM inbox_attachments a JOIN documents d ON d.id = a.document_id
        WHERE a.inbox_item_id = ${itemId} ORDER BY a.is_original, a.filename`;
      // Pièce principale : pièce jointe (PDF puis image) ; à défaut l'original (fichier déposé ou message)
      const pick = (pred: (m: string) => boolean) => atts.find((a) => (!a.is_original || it.source === "fichier") && pred(String(a.mime_type)));
      const doc = (pick((m) => m === "application/pdf") ?? pick((m) => m.startsWith("image/")) ?? pick(() => true) ?? atts[0])?.document_id as string | undefined;
      const receipt = (pick((m) => m === "application/pdf") ?? pick((m) => /^image\/(jpeg|png|webp)$/.test(m)))?.document_id as string | undefined;
      const excerpt = [it.sender ? `De : ${it.sender}` : null, it.body_text ? String(it.body_text).slice(0, 3000) : null, `Source : K'Inbox (${it.source})`].filter(Boolean).join("\n\n");
      const orgByName = (name: string, kind: "fournisseur" | "client") => orgIdByName(tx, u, name, kind);
      if (v.supplier_org_id === INBOX_NEW) v.supplier_org_id = await orgByName(String(v.new_supplier_name), "fournisseur");
      if (v.org_id === INBOX_NEW) v.org_id = await orgByName(String(v.new_supplier_name), "fournisseur");
      if (v.client_org_id === INBOX_NEW) v.client_org_id = await orgByName(String(v.new_client_name), "client");
      if (kind === "devis_fournisseur" && v.opportunity_id === INBOX_NEW) {
        const [o] = await tx`INSERT INTO opportunities (tenant_id, title, legal_entity_id, currency, description, owner_id)
          VALUES (${u.tenantId}, ${v.new_opportunity_title}, ${v.legal_entity_id}, ${v.currency}, ${excerpt.slice(0, 10000)}, ${u.userId}) RETURNING id`;
        v.opportunity_id = String(o!.id);
      }
      const newId = randomUUID();
      let createdKind: string, project: string | null = null, href: string;
      switch (kind) {
        case "prospect":
          await tx`INSERT INTO opportunities (id, tenant_id, title, legal_entity_id, client_org_id, currency, estimated_amount, deadline, description, owner_id)
            VALUES (${newId}, ${u.tenantId}, ${v.title}, ${v.legal_entity_id}, ${v.client_org_id}, ${v.currency}, ${v.estimated_amount}, ${v.deadline}, ${excerpt.slice(0, 10000)}, ${u.userId})`;
          createdKind = "opportunity"; href = `/business/opportunities/${newId}`; break;
        case "devis_fournisseur":
          await tx`INSERT INTO supplier_quotes (id, tenant_id, opportunity_id, supplier_org_id, currency, quote_ref, quote_date, document_id)
            VALUES (${newId}, ${u.tenantId}, ${v.opportunity_id}, ${v.supplier_org_id}, ${v.currency}, ${v.quote_ref}, ${v.quote_date}, ${doc ?? null})`;
          createdKind = "supplier_quote"; href = `/business/opportunities/${v.opportunity_id}?tab=devis`; break;
        case "facture":
          await tx`INSERT INTO invoices (id, tenant_id, project_id, direction, org_id, number, issue_date, due_date, currency, amount_ht, tax_amount, status, document_id, notes)
            VALUES (${newId}, ${u.tenantId}, ${v.project_id}, 'fournisseur', ${v.org_id}, ${v.number}, ${v.issue_date}, ${v.due_date}, ${v.currency}, ${v.amount_ht}, ${v.tax_amount ?? "0"},
              'brouillon', ${doc ?? null}, ${"Créée depuis K'Inbox"})`;
          createdKind = "invoice"; project = String(v.project_id); href = `/finance/invoices/${newId}`; break;
        case "action_projet":
          await tx`INSERT INTO actions (id, tenant_id, project_id, title, due_date, priority, description)
            VALUES (${newId}, ${u.tenantId}, ${v.project_id}, ${v.title}, ${v.due_date}, ${v.priority}, ${excerpt.slice(0, 5000)})`;
          createdKind = "action"; project = String(v.project_id); href = `/projects/${v.project_id}?tab=actions`; break;
        case "rapport_technique":
          await tx`INSERT INTO activities (id, tenant_id, project_id, kind, occurred_on, title, body)
            VALUES (${newId}, ${u.tenantId}, ${v.project_id}, 'document', ${new Date(String(it.received_at)).toISOString().slice(0, 10)}, ${v.title}, ${excerpt.slice(0, 20000)})`;
          if (v.equipment_id) for (const a of atts.filter((x) => !x.is_original || it.source === "fichier")) {
            await tx`INSERT INTO equipment_documents (tenant_id, equipment_id, document_id, caption) VALUES (${u.tenantId}, ${v.equipment_id}, ${a.document_id}, ${String(a.filename).slice(0, 300)})
              ON CONFLICT (equipment_id, document_id) DO NOTHING`;
          }
          createdKind = "activity"; project = String(v.project_id); href = `/projects/${v.project_id}?tab=journal`; break;
        case "depense":
          await tx`INSERT INTO expenses (id, tenant_id, project_id, employee_id, spent_on, category, label, currency, amount_ttc, tax_amount, document_id)
            VALUES (${newId}, ${u.tenantId}, ${v.project_id}, ${u.userId}, ${v.spent_on}, ${v.category}, ${v.label}, ${v.currency}, ${v.amount_ttc}, ${v.tax_amount ?? "0"}, ${receipt ?? null})`;
          createdKind = "expense"; project = String(v.project_id); href = `/finance/expenses/${newId}`; break;
      }
      const attaches = kind === "action_projet" || kind === "rapport_technique";
      // Rattaché si un traitement rattache l'élément à un projet (action, rapport) ; le rattachement existant n'est pas déplacé par une facture ou une dépense
      const status = attaches || it.status === "rattache" ? "rattache" : "traite";
      const projectId = attaches ? project : it.status === "rattache" ? (it.project_id as string | null) : project ?? (it.project_id as string | null);
      await tx`INSERT INTO inbox_outcomes (tenant_id, inbox_item_id, outcome, created_kind, created_id, project_id, client_token)
        VALUES (${u.tenantId}, ${itemId}, ${kind}, ${createdKind}, ${newId}, ${project}, ${token})`;
      await tx`UPDATE inbox_items SET outcome = coalesce(outcome, ${kind}), created_kind = coalesce(created_kind, ${createdKind}), created_id = coalesce(created_id, ${newId}::uuid),
        status = ${status}, project_id = ${projectId},
        activity_id = ${kind === "rapport_technique" ? newId : it.activity_id ?? null},
        equipment_id = coalesce(${(v.equipment_id as string | null) ?? null}::uuid, equipment_id) WHERE id = ${itemId}`;
      return { href, project };
    });
    refresh(`/inbox/${itemId}`, ...(out.project ? [`/projects/${out.project}`] : []), "/business", "/finance");
    return { ok: true, data: { href: out.href } };
  } catch (e) {
    if (e instanceof Error && e.message === "introuvable") return { error: "errors.forbidden" };
    if (e instanceof Error && e.message === "deja") return { error: "inbox.outcome.already" };
    if (/Rattachement interdit/.test(String((e as Error)?.message))) return { error: "inbox.err.projectForbidden" };
    return mapError(e);
  }
}
