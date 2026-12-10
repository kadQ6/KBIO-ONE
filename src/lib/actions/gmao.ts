"use server";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { detectInboxKind, MAX_UPLOAD_BYTES, putObject } from "@/lib/storage";
import { CHECK_OUTCOMES, MODEL_DOC_TYPES, WORKSHOP_OUTCOMES, WORKSHOP_STATUSES, WO_STATUSES } from "@/lib/domain/gmao";
import { mapError, type ActionState } from "./result";
import { serverToday } from "@/lib/time/server";

const uuid = z.uuid();
const refresh = (projectId?: string) => {
  revalidatePath("/biomedical", "layout");
  revalidatePath("/today");
  if (projectId) revalidatePath(`/projects/${projectId}`);
};

/** Change le statut d'une demande / OT (transitions et horodatages contrôlés en base). Résolution et rejet exigent un texte. */
export async function setWorkOrderStatusAction(id: string, status: string, text?: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const s = z.enum(WO_STATUSES).parse(status);
    const note = z.string().trim().max(5000).optional().parse(text) || null;
    if ((s === "resolu" || s === "rejete") && !note) return { error: "errors.validation" };
    const rows = await dbAsCurrentUser((tx) => s === "resolu"
      ? tx`UPDATE work_orders SET status = ${s}, resolution = ${note} WHERE id = ${uuid.parse(id)} RETURNING project_id`
      : s === "rejete"
        ? tx`UPDATE work_orders SET status = ${s}, reject_reason = ${note} WHERE id = ${uuid.parse(id)} RETURNING project_id`
        : tx`UPDATE work_orders SET status = ${s} WHERE id = ${uuid.parse(id)} RETURNING project_id`);
    if (!rows.length) return { error: "errors.forbidden" };
    refresh(String(rows[0]!.project_id));
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Crée l'intervention corrective liée à l'OT (équipement rattaché) et passe l'OT « en cours ». */
export async function interventionFromWorkOrderAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const res = await dbAsCurrentUser(async (tx, u) => {
      const [w] = await tx`SELECT * FROM work_orders WHERE id = ${uuid.parse(id)} FOR UPDATE`; // double clic : une seule intervention
      if (!w || w.intervention_id || !["demande", "planifie", "en_cours"].includes(String(w.status))) return null;
      const itv = randomUUID();
      await tx`INSERT INTO interventions ${tx({
        id: itv, tenant_id: u.tenantId, project_id: w.project_id, types: ["corrective"], title: `${w.code} — ${w.title}`.slice(0, 300),
        started_on: (await serverToday()), lead_id: w.assignee_id ?? u.userId,
      })}`;
      if (w.equipment_id) await tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id) VALUES (${u.tenantId}, ${itv}, ${w.equipment_id})`;
      await tx`UPDATE work_orders SET intervention_id = ${itv}, status = CASE WHEN status = 'en_cours' THEN status ELSE 'en_cours' END WHERE id = ${w.id}`;
      return { itv, project: String(w.project_id) };
    });
    if (!res) return { error: "errors.forbidden" };
    refresh(res.project);
    return { ok: true, data: { id: res.itv } };
  } catch (e) {
    return mapError(e);
  }
}

const DELETABLE = {
  budget: { table: "gmao_budget_lines", cap: "biomedical.validate" },
  cost: { table: "maintenance_costs", cap: "biomedical.edit" },
  technician: { table: "gmao_technicians", cap: "biomedical.validate" },
  protocol: { table: "gmao_protocols", cap: "biomedical.validate" },
  protocolItem: { table: "gmao_protocol_items", cap: "biomedical.validate" },
  worker: { table: "intervention_workers", cap: "biomedical.edit" },
  checklist: { table: "intervention_checklists", cap: "biomedical.edit" },
  interventionTool: { table: "intervention_tools", cap: "biomedical.edit" },
  calibration: { table: "tool_calibrations", cap: "biomedical.edit" },
  stockLevel: { table: "stock_levels", cap: "biomedical.edit" },
  accessory: { table: "equipment_accessories", cap: "biomedical.edit" },
  modelDoc: { table: "model_documents", cap: "biomedical.edit" },
} as const;
export type GmaoDeletable = keyof typeof DELETABLE;

/** Libère le reliquat d'une réservation de pièces (stock rendu disponible). */
export async function releasePartReservationAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const res = await dbAsCurrentUser((tx) => tx`UPDATE part_reservations SET status = 'liberee' WHERE id = ${uuid.parse(id)} AND status = 'active'`);
    if (res.count === 0) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Suppression d'une ligne GMAO (périmètre contrôlé par RLS ; éléments d'intervention verrouillés après validation). */
export async function deleteGmaoRowAction(kind: GmaoDeletable, id: string): Promise<ActionState> {
  try {
    const def = DELETABLE[z.enum(Object.keys(DELETABLE) as [GmaoDeletable]).parse(kind)];
    await requireCapability(def.cap);
    const res = await dbAsCurrentUser((tx) => tx`DELETE FROM ${tx(def.table)} WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Instancie une checklist sur l'intervention : copie figée des points du protocole (libellés, critères, révision). */
export async function startChecklistAction(interventionId: string, protocolId: string, equipmentId?: string | null): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const i = uuid.parse(interventionId), p = uuid.parse(protocolId), e = equipmentId ? uuid.parse(equipmentId) : null;
    const ok = await dbAsCurrentUser(async (tx, u) => {
      const [pr] = await tx`SELECT p.name, p.revision FROM gmao_protocols p JOIN interventions i ON i.project_id = p.project_id
        WHERE p.id = ${p} AND i.id = ${i} AND p.active`;
      if (!pr) return false;
      if (e && !(await tx`SELECT 1 FROM intervention_equipment WHERE intervention_id = ${i} AND equipment_id = ${e}`).length) return false;
      const c = randomUUID();
      await tx`INSERT INTO intervention_checklists (id, tenant_id, intervention_id, protocol_id, protocol_name, protocol_revision, equipment_id)
        VALUES (${c}, ${u.tenantId}, ${i}, ${p}, ${pr.name as string}, ${(pr.revision as string | null) ?? null}, ${e})`;
      await tx`INSERT INTO checklist_results (tenant_id, checklist_id, intervention_id, position, label, kind, unit, min_value, max_value, criterion_source, required)
        SELECT ${u.tenantId}, ${c}, ${i}, position, label, kind, unit, min_value, max_value, criterion_source, required
        FROM gmao_protocol_items WHERE protocol_id = ${p} ORDER BY position`;
      return true;
    });
    if (!ok) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Renseigne un point de checklist (conformité des mesures calculée en base à partir des critères figés). */
export async function setChecklistResultAction(id: string, input: { outcome: string | null; value: string | null; comment: string | null }): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const outcome = input.outcome ? z.enum(CHECK_OUTCOMES).parse(input.outcome) : null;
    const raw = (input.value ?? "").replace(/\s/g, "").replace(",", ".");
    if (raw && !/^-?\d+(\.\d+)?$/.test(raw)) return { error: "errors.validation" };
    const comment = z.string().trim().max(1000).nullish().parse(input.comment) || null;
    const res = await dbAsCurrentUser((tx) => tx`UPDATE checklist_results SET outcome = ${outcome}, value = ${raw || null}, comment = ${comment} WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Rattache / détache un site à la base GMAO (sites du projet). */
export async function setProjectSiteAction(projectId: string, siteId: string, linked: boolean): Promise<ActionState> {
  try {
    await requireCapability("biomedical.validate");
    const p = uuid.parse(projectId), s = uuid.parse(siteId);
    const res = await dbAsCurrentUser((tx, u) => linked
      ? tx`INSERT INTO project_sites (tenant_id, project_id, site_id) VALUES (${u.tenantId}, ${p}, ${s}) ON CONFLICT DO NOTHING`
      : tx`DELETE FROM project_sites WHERE project_id = ${p} AND site_id = ${s}`);
    if (!linked && res.count === 0) return { error: "errors.forbidden" };
    refresh(p);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

const transferSchema = z.object({
  part_id: uuid, from: uuid.nullable(), to: uuid.nullable(),
  quantity: z.string().trim().transform((v) => v.replace(/\s/g, "").replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d+)?$/)).refine((v) => Number(v) > 0),
  moved_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), notes: z.string().trim().max(1000).nullish(),
}).refine((d) => d.from !== d.to);

/** Transfert entre magasins (central ↔ base, base ↔ base) : deux mouvements opposés liés, niveau du magasin source contrôlé. */
export async function transferStockAction(input: { part_id: string; from: string | null; to: string | null; quantity: string; moved_on: string; notes?: string | null }): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const d = transferSchema.safeParse(input);
    if (!d.success) return { error: "errors.validation" };
    const { part_id, from, to, quantity, moved_on } = d.data;
    const notes = d.data.notes || null;
    const tr = randomUUID();
    await dbAsCurrentUser(async (tx, u) => {
      await tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id, transfer_id, moved_on, notes)
        VALUES (${u.tenantId}, ${part_id}, 'transfert', ${"-" + quantity}, ${from}, ${tr}, ${moved_on}, ${notes})`;
      await tx`INSERT INTO stock_movements (tenant_id, part_id, kind, quantity, project_id, transfer_id, moved_on, notes)
        VALUES (${u.tenantId}, ${part_id}, 'transfert', ${quantity}, ${to}, ${tr}, ${moved_on}, ${notes})`;
    });
    refresh();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Fait avancer un passage atelier ; la sortie exige l'issue et la date (réparation décrite si réparé — contrôlé en base). */
export async function setWorkshopStatusAction(id: string, status: string, exit?: { outcome: string; released_on: string; returned_to?: string | null }): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const s = z.enum(WORKSHOP_STATUSES).parse(status);
    const j = uuid.parse(id);
    let rows;
    if (s === "sorti") {
      const x = z.object({ outcome: z.enum(WORKSHOP_OUTCOMES), released_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), returned_to: z.string().trim().max(200).nullish() }).safeParse(exit);
      if (!x.success) return { error: "errors.validation" };
      rows = await dbAsCurrentUser((tx) => tx`UPDATE workshop_jobs SET status = 'sorti', outcome = ${x.data.outcome}, released_on = ${x.data.released_on},
        returned_to = coalesce(${x.data.returned_to || null}, returned_to) WHERE id = ${j} RETURNING project_id`);
    } else {
      rows = await dbAsCurrentUser((tx) => tx`UPDATE workshop_jobs SET status = ${s} WHERE id = ${j} RETURNING project_id`);
    }
    if (!rows.length) return { error: "errors.forbidden" };
    refresh(String(rows[0]!.project_id));
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Crée l'intervention corrective liée au passage atelier (équipement rattaché) pour tracer pièces, heures et checklists. */
export async function interventionFromWorkshopAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const res = await dbAsCurrentUser(async (tx, u) => {
      const [j] = await tx`SELECT j.*, e.code AS eq_code, e.designation FROM workshop_jobs j JOIN equipment e ON e.id = j.equipment_id WHERE j.id = ${uuid.parse(id)} FOR UPDATE OF j`;
      if (!j || j.intervention_id || j.status === "sorti") return null;
      const itv = randomUUID();
      await tx`INSERT INTO interventions ${tx({
        id: itv, tenant_id: u.tenantId, project_id: j.project_id, types: ["corrective"], title: `${j.code} — ${j.eq_code} ${j.designation}`.slice(0, 300),
        started_on: (await serverToday()), lead_id: u.userId,
      })}`;
      await tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id) VALUES (${u.tenantId}, ${itv}, ${j.equipment_id})`;
      await tx`UPDATE workshop_jobs SET intervention_id = ${itv} WHERE id = ${j.id}`;
      return { itv, project: String(j.project_id) };
    });
    if (!res) return { error: "errors.forbidden" };
    refresh(res.project);
    return { ok: true, data: { id: res.itv } };
  } catch (e) {
    return mapError(e);
  }
}

const modelDocSchema = z.object({
  manufacturer: z.string().trim().min(1).max(200), model: z.string().trim().max(200).nullish().transform((v) => v || null),
  doc_type: z.enum(MODEL_DOC_TYPES), title: z.string().trim().max(300).nullish().transform((v) => v || null),
  revision: z.string().trim().max(30).nullish().transform((v) => v || null), language: z.string().trim().max(10).nullish().transform((v) => v || null),
  issued_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().or(z.literal("")).transform((v) => v || null),
});

/**
 * Documentation technique d'un modèle (fabricant + modèle ; modèle vide = tous les modèles du fabricant) :
 * PDF, Word, Excel, texte ou image vérifiés par signature ; fichier dédoublonné par empreinte.
 */
export async function uploadModelDocumentAction(form: FormData): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const meta = modelDocSchema.safeParse(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string")));
    if (!meta.success) return { error: "errors.validation" };
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "gmao.err.badDocument" };
    if (file.size > MAX_UPLOAD_BYTES) return { error: "business.import.tooLarge" };
    const buf = Buffer.from(await file.arrayBuffer());
    const kind = detectInboxKind(file.name, buf);
    if (!kind || kind.mime === "message/rfc822") return { error: "gmao.err.badDocument" };
    const ok = await dbAsCurrentUser(async (tx, u) => {
      const { key, hash } = await putObject(u.tenantId, buf);
      const name = `${path.basename(file.name, path.extname(file.name)).slice(0, 200) || "document"}.${kind.ext}`;
      await tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
        VALUES (${randomUUID()}, ${u.tenantId}, ${name}, ${kind.mime}, ${buf.length}, ${hash}, ${key}, 'documentation_technique')
        ON CONFLICT (tenant_id, sha256) DO NOTHING`;
      const [doc] = await tx`SELECT id FROM documents WHERE sha256 = ${hash}`;
      if (!doc) return false;
      const m = meta.data;
      await tx`INSERT INTO model_documents (tenant_id, manufacturer, model, doc_type, title, revision, language, issued_on, document_id)
        VALUES (${u.tenantId}, ${m.manufacturer}, ${m.model}, ${m.doc_type}, ${m.title ?? path.basename(file.name).slice(0, 300)}, ${m.revision}, ${m.language}, ${m.issued_on}, ${doc.id as string})
        ON CONFLICT (tenant_id, model_key, document_id) DO NOTHING`;
      return true;
    });
    if (!ok) return { error: "errors.forbidden" };
    refresh();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}
