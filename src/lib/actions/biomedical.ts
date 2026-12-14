"use server";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { getFormatter, getTranslations } from "next-intl/server";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import type { Tx } from "@/lib/db";
import {
  dedupeKey, detectEquipmentMapping, EQUIPMENT_FIELDS, interventionDraftSchema, parseEquipmentRows, SIGNER_ROLES, stableStringify,
  type EquipmentMapping, type ParsedEquipment,
} from "@/lib/domain/biomedical";
import { renderInterventionReport, type ReportData } from "@/lib/pdf/intervention-report";
import { loadIntervention } from "@/lib/queries/biomedical";
import { readSpreadsheet } from "@/lib/spreadsheet";
import { detectImage, detectKind, getObject, MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES, putObject } from "@/lib/storage";
import { mapError, type ActionState } from "./result";

const uuid = z.uuid();
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

function revalidateBio(projectId?: string | null, interventionId?: string | null) {
  revalidatePath("/biomedical", "layout");
  revalidatePath("/field");
  revalidatePath("/today");
  if (projectId) revalidatePath(`/projects/${projectId}`);
  if (interventionId) revalidatePath(`/biomedical/interventions/${interventionId}`);
}

async function storeDocument(tx: Tx, tenantId: string, buf: Buffer, filename: string, mime: string, category: string): Promise<string | null> {
  const { key, hash } = await putObject(tenantId, buf);
  await tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
           VALUES (${randomUUID()}, ${tenantId}, ${filename.slice(0, 300)}, ${mime}, ${buf.length}, ${hash}, ${key}, ${category})
           ON CONFLICT (tenant_id, sha256) DO NOTHING`;
  const [doc] = await tx`SELECT id FROM documents WHERE sha256 = ${hash}`;
  return doc ? String(doc.id) : null;
}

/* ================================================================ Import de parc (aperçu → validation) */
export type EquipmentPreview = {
  documentId: string; filename: string; sheets: string[]; sheet: string; headerRow: number; mapping: EquipmentMapping;
  header: string[]; lines: (ParsedEquipment & { existing: string | null })[]; total: number;
};
type PreviewResult = { ok: true; preview: EquipmentPreview } | { ok: false; error: string };

/** Marque ajoutée au code d'un équipement archivé correspondant (aperçu d'import). */
const ARCHIVED_MARK = "(archivé)";

async function existingKeys(tx: Tx, lines: ParsedEquipment[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const codes = lines.map((l) => l.code).filter((c): c is string => !!c);
  const serials = lines.map((l) => l.serial_number).filter((c): c is string => !!c);
  if (!codes.length && !serials.length) return out;
  // Audit 2026-12 : les équipements ARCHIVÉS comptent aussi (jamais recréés à l'identique ; à réactiver). Actifs prioritaires.
  const rows = await tx`SELECT code, manufacturer, model, serial_number, archived_at IS NOT NULL AS archived FROM equipment
    WHERE (code = ANY(${codes}) OR app.norm(serial_number) = ANY(SELECT app.norm(x) FROM unnest(${serials}::text[]) x))
    ORDER BY (archived_at IS NOT NULL) DESC`;
  for (const r of rows) {
    const v = r.archived ? `${String(r.code)} ${ARCHIVED_MARK}` : String(r.code);
    out.set(`code:${String(r.code).toUpperCase()}`, v);
    const k = dedupeKey({ manufacturer: r.manufacturer as string, model: r.model as string, serial_number: r.serial_number as string });
    if (k) out.set(k, v);
  }
  return out;
}
const existingOf = (m: Map<string, string>, l: ParsedEquipment) =>
  (l.code ? m.get(`code:${l.code}`) : undefined) ?? (dedupeKey({ ...l, code: null }) ? m.get(dedupeKey({ ...l, code: null })!) : undefined) ?? null;

async function previewFromDoc(tx: Tx, documentId: string, opts: { sheet?: string | null; headerRow?: number; mapping?: EquipmentMapping }): Promise<PreviewResult> {
  const [doc] = await tx`SELECT id, filename, storage_key FROM documents WHERE id = ${documentId}`;
  if (!doc) return { ok: false, error: "errors.forbidden" };
  const filename = String(doc.filename);
  const kind = filename.toLowerCase().endsWith(".csv") ? "csv" : "xlsx";
  const sheets = await readSpreadsheet(kind, await getObject(String(doc.storage_key)));
  const sheet = sheets.find((s) => s.name === opts.sheet) ?? sheets.find((s) => s.rows.length > 1) ?? sheets[0];
  if (!sheet) return { ok: false, error: "bio.import.noLines" };
  const auto = detectEquipmentMapping(sheet.rows);
  const headerRow = opts.headerRow ?? auto.headerRow;
  const mapping = opts.mapping ?? auto.mapping;
  const all = parseEquipmentRows(sheet.rows, headerRow, mapping);
  const ex = await existingKeys(tx, all);
  return {
    ok: true,
    preview: {
      documentId, filename, sheets: sheets.map((s) => s.name), sheet: sheet.name, headerRow, mapping,
      header: (sheet.rows[headerRow] ?? []).map((c) => String(c ?? "")), total: all.length,
      lines: all.slice(0, 200).map((l) => ({ ...l, existing: existingOf(ex, l) })),
    },
  };
}

export async function uploadEquipmentFileAction(form: FormData): Promise<PreviewResult> {
  try {
    await requireCapability("biomedical.edit");
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "business.import.badFile" };
    if (file.size > MAX_UPLOAD_BYTES) return { ok: false, error: "business.import.tooLarge" };
    const buf = Buffer.from(await file.arrayBuffer());
    const filename = path.basename(file.name).slice(0, 300);
    const kind = detectKind(filename, buf);
    if (kind !== "xlsx" && kind !== "csv") return { ok: false, error: "business.import.badFile" };
    return await dbAsCurrentUser(async (tx, u) => {
      const docId = await storeDocument(tx, u.tenantId, buf, filename, kind === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv", "import_parc");
      if (!docId) return { ok: false as const, error: "errors.forbidden" };
      return previewFromDoc(tx, docId, {});
    });
  } catch (e) {
    return { ok: false, error: mapError(e)?.error ?? "errors.generic" };
  }
}

const mappingSchema = z.partialRecord(z.enum(EQUIPMENT_FIELDS), z.number().int().min(0).max(200)).transform((m) => m as EquipmentMapping);
const optsSchema = z.object({ sheet: z.string().max(200).nullish(), headerRow: z.number().int().min(0).max(5000).optional(), mapping: mappingSchema.optional() });

export async function previewEquipmentImportAction(documentId: string, opts: z.input<typeof optsSchema>): Promise<PreviewResult> {
  try {
    await requireCapability("biomedical.edit");
    return await dbAsCurrentUser((tx) => previewFromDoc(tx, uuid.parse(documentId), optsSchema.parse(opts)));
  } catch (e) {
    return { ok: false, error: mapError(e)?.error ?? "errors.generic" };
  }
}

const confirmSchema = optsSchema.extend({
  headerRow: z.number().int().min(0).max(5000), mapping: mappingSchema,
  organization_id: z.uuid().nullish().or(z.literal("")).transform((v) => v || null),
  site_id: z.uuid().nullish().or(z.literal("")).transform((v) => v || null),
  project_id: z.uuid().nullish().or(z.literal("")).transform((v) => v || null),
});

/** Étape 2 : création des équipements nouveaux ; doublons (fichier ou base) ignorés et listés ; provenance conservée. */
export async function confirmEquipmentImportAction(documentId: string, input: z.input<typeof confirmSchema>): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const d = confirmSchema.parse(input);
    const docId = uuid.parse(documentId);
    const res = await dbAsCurrentUser(async (tx, u) => {
      const [doc] = await tx`SELECT filename, storage_key FROM documents WHERE id = ${docId}`;
      if (!doc) return null;
      const kind = String(doc.filename).toLowerCase().endsWith(".csv") ? "csv" : "xlsx";
      const sheets = await readSpreadsheet(kind, await getObject(String(doc.storage_key)));
      const sheet = sheets.find((s) => s.name === d.sheet) ?? sheets[0];
      if (!sheet) return null;
      const lines = parseEquipmentRows(sheet.rows, d.headerRow, d.mapping);
      const ex = await existingKeys(tx, lines);
      const locs = d.site_id ? await tx`SELECT id, app.norm(name) AS n FROM locations WHERE site_id = ${d.site_id} AND archived_at IS NULL` : [];
      let inserted = 0, duplicates = 0;
      const errors: string[] = [];
      const rows: { row: number; values: Record<string, unknown> }[] = [];
      for (const l of lines) {
        if (l.warnings.includes("duplicateInFile") || existingOf(ex, l)) { duplicates++; continue; }
        const loc = l.location ? locs.find((x) => x.n === l.location!.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()) : undefined;
        rows.push({ row: l.row, values: {
          id: randomUUID(), tenant_id: u.tenantId, code: l.code ?? "", designation: l.designation, family: l.family, manufacturer: l.manufacturer, model: l.model,
          serial_number: l.serial_number, organization_id: d.organization_id, site_id: d.site_id, location_id: loc?.id ?? null, status: l.status,
          criticality: l.criticality, commissioned_on: l.commissioned_on, warranty_end: l.warranty_end, project_id: d.project_id ?? null,
          notes: [l.notes, l.location && !loc ? `Localisation : ${l.location}` : null].filter(Boolean).join("\n") || null,
          source: JSON.stringify({ document_id: docId, file: doc.filename, sheet: kind === "xlsx" ? sheet.name : null, row: l.row }),
        } });
      }
      // Lots de 500 (un point de sauvegarde par lot, pas par ligne : un point par ligne épuisait la table de verrous vers 12 000 lignes).
      // Doublons concurrents ignorés par ON CONFLICT ; lot en erreur → repli ligne à ligne pour isoler les lignes fautives.
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        try {
          const r = await tx.savepoint((sp) => sp`INSERT INTO equipment ${sp(chunk.map((c) => c.values) as Record<string, unknown>[])} ON CONFLICT DO NOTHING RETURNING id`);
          inserted += r.length; duplicates += chunk.length - r.length;
        } catch {
          for (const c of chunk) {
            try {
              const r = await tx.savepoint((sp) => sp`INSERT INTO equipment ${sp(c.values)} ON CONFLICT DO NOTHING RETURNING id`);
              if (r.length) inserted++; else duplicates++;
            } catch { errors.push(String(c.row)); }
          }
        }
      }
      return { inserted: String(inserted), duplicates: String(duplicates), errors: String(errors.length), errorRows: errors.slice(0, 20).join(", ") };
    });
    if (!res) return { error: "errors.forbidden" };
    revalidateBio(d.project_id);
    return { ok: true, data: res };
  } catch (e) {
    return mapError(e);
  }
}

/* ================================================================ Rattachements */
/** Rattache un équipement (par code interne / QR) à une intervention en brouillon ou terminée. */
export async function addInterventionEquipmentAction(interventionId: string, code: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const i = uuid.parse(interventionId);
    const c = z.string().trim().toUpperCase().min(1).max(40).parse(code);
    const projectId = await dbAsCurrentUser(async (tx, u) => {
      const [e] = await tx`SELECT id FROM equipment WHERE code = ${c} AND archived_at IS NULL`;
      if (!e) return "unknown";
      await tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id) VALUES (${u.tenantId}, ${i}, ${e.id}) ON CONFLICT DO NOTHING`;
      const [p] = await tx`SELECT project_id FROM interventions WHERE id = ${i}`;
      return p ? String(p.project_id) : null;
    });
    if (projectId === "unknown") return { error: "bio.err.unknownCode" };
    revalidateBio(projectId, i);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Rattache un équipement (par code) à la base GMAO du projet ; s'il appartient à une autre base, c'est un transfert (tracé). */
export async function linkProjectEquipmentAction(projectId: string, code: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const p = uuid.parse(projectId);
    const c = z.string().trim().toUpperCase().min(1).max(40).parse(code);
    const ok = await dbAsCurrentUser(async (tx) => {
      const [e] = await tx`SELECT id FROM equipment WHERE code = ${c} AND archived_at IS NULL`;
      if (!e) return false;
      const res = await tx`UPDATE equipment SET project_id = ${p} WHERE id = ${e.id as string} AND project_id IS DISTINCT FROM ${p}`;
      if (res.count === 0) {
        const [same] = await tx`SELECT 1 FROM equipment WHERE id = ${e.id as string} AND project_id = ${p}`;
        if (!same) throw Object.assign(new Error("forbidden"), { code: "42501" });
      }
      return true;
    });
    if (!ok) return { error: "bio.err.unknownCode" };
    revalidateBio(p);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

const DELETABLE = { interventionEquipment: "intervention_equipment", measurement: "measurements", attendee: "training_attendees", photo: "intervention_photos",
  document: "intervention_documents", projectEquipment: "equipment", equipmentDocument: "equipment_documents", plan: "maintenance_plans" } as const;

export async function deleteBioRowAction(kind: keyof typeof DELETABLE, id: string, extra?: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const table = DELETABLE[kind];
    if (!table) return { error: "errors.validation" };
    const res = await dbAsCurrentUser((tx) => kind === "projectEquipment"
      ? tx`UPDATE equipment SET project_id = NULL WHERE project_id = ${uuid.parse(id)} AND id = ${uuid.parse(extra)}` // retiré de la base (tracé)
      : tx`DELETE FROM ${tx(table)} WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidateBio(kind === "projectEquipment" ? id : null);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/* ================================================================ Statuts, validation, autorisation */
export async function setInterventionStatusAction(id: string, status: string): Promise<ActionState> {
  try {
    const to = z.enum(["brouillon", "terminee", "validee", "annulee"]).parse(status);
    await requireCapability(to === "validee" ? "biomedical.validate" : "biomedical.edit");
    const i = uuid.parse(id);
    const r = await dbAsCurrentUser(async (tx) => {
      const [cur] = await tx`SELECT project_id, result FROM interventions WHERE id = ${i}`;
      if (!cur) return { error: "errors.forbidden" };
      if (to === "terminee" && !cur.result) return { error: "bio.err.resultRequired" };
      const res = await tx`UPDATE interventions SET status = ${to} WHERE id = ${i}`;
      return res.count ? { projectId: String(cur.project_id) } : { error: "errors.forbidden" };
    });
    if ("error" in r) return r;
    revalidateBio(r.projectId, i);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

const authSchema = z.object({
  decision: z.enum(["autorisee", "refusee"]), client_signatory: z.string().trim().max(200).nullish().transform((v) => v || null),
  note: z.string().trim().max(2000).nullish().transform((v) => v || null),
});
/** Autorisation d'exploitation clinique : décision humaine habilitée, distincte de la validation technique/qualité. */
export async function authorizeInterventionAction(id: string, input: z.input<typeof authSchema>): Promise<ActionState> {
  try {
    await requireCapability("biomedical.validate");
    const i = uuid.parse(id);
    const d = authSchema.parse(input);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE interventions SET authorization_status = ${d.decision}, client_signatory = ${d.client_signatory},
      authorization_note = ${d.note} WHERE id = ${i} RETURNING project_id`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidateBio(String(res[0]!.project_id), i);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/* ================================================================ Signatures et photos */
const sigSchema = z.object({ signer_name: z.string().trim().min(1).max(200), signer_role: z.enum(SIGNER_ROLES), image_png: z.string().startsWith("data:image/png;base64,").max(300000) });

export async function addSignatureAction(interventionId: string, input: z.input<typeof sigSchema>): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const i = uuid.parse(interventionId);
    const d = sigSchema.parse(input);
    await dbAsCurrentUser((tx, u) => tx`INSERT INTO signatures (tenant_id, intervention_id, signer_name, signer_role, image_png, sha256)
      VALUES (${u.tenantId}, ${i}, ${d.signer_name}, ${d.signer_role}, ${d.image_png}, ${sha(d.image_png)})`);
    revalidateBio(null, i);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Photo d'intervention (idempotente : même fichier = même document, une seule fois par intervention). */
export async function uploadInterventionPhotoAction(interventionId: string, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const i = uuid.parse(interventionId);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "bio.err.badImage" };
    if (file.size > MAX_IMAGE_BYTES) return { error: "business.import.tooLarge" };
    const buf = Buffer.from(await file.arrayBuffer());
    const img = detectImage(buf);
    if (!img) return { error: "bio.err.badImage" };
    const caption = z.string().trim().max(300).nullish().parse(form.get("caption")) || null;
    const ok = await dbAsCurrentUser(async (tx, u) => {
      const [itv] = await tx`SELECT id FROM interventions WHERE id = ${i}`;
      if (!itv) return false;
      const name = `${path.basename(file.name, path.extname(file.name)).slice(0, 200) || "photo"}.${img.ext}`;
      const docId = await storeDocument(tx, u.tenantId, buf, name, img.mime, "photo_intervention");
      if (!docId) return false;
      await tx`INSERT INTO intervention_photos (tenant_id, intervention_id, document_id, caption) VALUES (${u.tenantId}, ${i}, ${docId}, ${caption})
               ON CONFLICT (intervention_id, document_id) DO NOTHING`;
      return true;
    });
    if (!ok) return { error: "errors.forbidden" };
    revalidateBio(null, i);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Document PDF d'intervention (PV signé, fiche scannée…). Idempotent comme les photos. */
export async function uploadInterventionDocumentAction(interventionId: string, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const i = uuid.parse(interventionId);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "bio.err.badPdf" };
    if (file.size > MAX_UPLOAD_BYTES) return { error: "business.import.tooLarge" };
    const buf = Buffer.from(await file.arrayBuffer());
    if (detectKind(file.name, buf) !== "pdf") return { error: "bio.err.badPdf" };
    const caption = z.string().trim().max(300).nullish().parse(form.get("caption")) || null;
    const ok = await dbAsCurrentUser(async (tx, u) => {
      const [itv] = await tx`SELECT id FROM interventions WHERE id = ${i}`;
      if (!itv) return false;
      const name = `${path.basename(file.name, path.extname(file.name)).slice(0, 200) || "document"}.pdf`;
      const docId = await storeDocument(tx, u.tenantId, buf, name, "application/pdf", "document_intervention");
      if (!docId) return false;
      await tx`INSERT INTO intervention_documents (tenant_id, intervention_id, document_id, caption) VALUES (${u.tenantId}, ${i}, ${docId}, ${caption})
               ON CONFLICT (intervention_id, document_id) DO NOTHING`;
      return true;
    });
    if (!ok) return { error: "errors.forbidden" };
    revalidateBio(null, i);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/* ================================================================ Synchronisation hors ligne (idempotente) */
export type SyncResult = { status: "created"; id: string; code: string } | { status: "duplicate"; id: string; code: string }
  | { status: "conflict"; id: string; code: string } | { status: "error"; error: string; codes?: string[] };

/**
 * Crée l'intervention saisie hors ligne en une transaction. Idempotence : identifiant client unique.
 * Même identifiant + même contenu → « déjà synchronisée » ; contenu différent → conflit (le brouillon local est conservé).
 */
export async function syncInterventionDraftAction(raw: unknown): Promise<SyncResult> {
  try {
    await requireCapability("field.use");
    const parsed = interventionDraftSchema.safeParse(raw);
    if (!parsed.success) return { status: "error", error: "errors.validation" };
    const d = parsed.data;
    const hash = sha(stableStringify(d));
    const r = await dbAsCurrentUser(async (tx, u): Promise<SyncResult> => {
      const existing = async (): Promise<SyncResult | null> => {
        const [ex] = await tx`SELECT id, code, payload_hash FROM interventions WHERE client_uuid = ${d.client_uuid}`;
        return ex ? { status: ex.payload_hash === hash ? "duplicate" as const : "conflict" as const, id: String(ex.id), code: String(ex.code) } : null;
      };
      const prior = await existing();
      if (prior) return prior;
      const codes = [...new Set([...d.equipment_codes, ...d.measurements.map((m) => m.equipment_code), ...d.reservations.map((x) => x.equipment_code)]
        .filter((c): c is string => !!c).map((c) => c.toUpperCase()))];
      const eq = codes.length ? await tx`SELECT id, code FROM equipment WHERE code = ANY(${codes}) AND archived_at IS NULL` : [];
      const byCode = new Map(eq.map((e) => [String(e.code), String(e.id)]));
      const unknown = codes.filter((c) => !byCode.has(c));
      if (unknown.length) return { status: "error", error: "bio.sync.unknownCodes", codes: unknown };
      const id = randomUUID();
      const ins = await tx`INSERT INTO interventions ${tx({
        id, tenant_id: u.tenantId, project_id: d.project_id, site_id: d.site_id, types: d.types, title: d.title, started_on: d.started_on,
        ended_on: d.ended_on, lead_id: u.userId, co_workers: d.co_workers, work_done: d.work_done, result: d.result, recommendations: d.recommendations,
        duration_hours: d.duration_hours, status: "brouillon", client_uuid: d.client_uuid, payload_hash: hash,
      })} ON CONFLICT (tenant_id, client_uuid) DO NOTHING`;
      if (ins.count === 0) return (await existing()) ?? { status: "error", error: "errors.conflict" };
      for (const c of codes) {
        await tx`INSERT INTO intervention_equipment (tenant_id, intervention_id, equipment_id) VALUES (${u.tenantId}, ${id}, ${byCode.get(c)!}) ON CONFLICT DO NOTHING`;
      }
      for (const m of d.measurements) {
        await tx`INSERT INTO measurements ${tx({
          tenant_id: u.tenantId, intervention_id: id, equipment_id: m.equipment_code ? byCode.get(m.equipment_code.toUpperCase())! : null,
          label: m.label, value: m.value, unit: m.unit, min_value: m.min_value, max_value: m.max_value, criterion_source: m.criterion_source,
        })}`;
      }
      for (const a of d.attendees) await tx`INSERT INTO training_attendees ${tx({ tenant_id: u.tenantId, intervention_id: id, ...a })}`;
      for (const x of d.reservations) {
        await tx`INSERT INTO reservations ${tx({
          tenant_id: u.tenantId, project_id: d.project_id, intervention_id: id, site_id: d.site_id, title: x.title, is_blocking: x.is_blocking,
          action_required: x.action_required, equipment_id: x.equipment_code ? byCode.get(x.equipment_code.toUpperCase())! : null,
        })}`;
      }
      for (const s of d.signatures) {
        await tx`INSERT INTO signatures ${tx({ tenant_id: u.tenantId, intervention_id: id, signer_name: s.signer_name, signer_role: s.signer_role,
          image_png: s.image_png, sha256: sha(s.image_png), signed_at: s.signed_at })}`;
      }
      if (d.finished) await tx`UPDATE interventions SET status = 'terminee' WHERE id = ${id}`;
      const [row] = await tx`SELECT code FROM interventions WHERE id = ${id}`;
      return { status: "created", id, code: String(row!.code) };
    });
    if (r.status === "created") revalidateBio(d.project_id, r.id);
    return r;
  } catch (e) {
    return { status: "error", error: mapError(e)?.error ?? "errors.generic" };
  }
}

/* ================================================================ PV PDF versionné */
export async function generateReportAction(interventionId: string): Promise<ActionState> {
  try {
    await requireCapability("biomedical.edit");
    const i = uuid.parse(interventionId);
    const t = await getTranslations();
    const fmt = await getFormatter();
    const r = await dbAsCurrentUser(async (tx, u) => {
      const det = await loadIntervention(tx, i);
      if (!det) return null;
      const { itv } = det;
      const [{ n }] = (await tx`SELECT coalesce(max(report_no), 0) + 1 AS n FROM intervention_reports WHERE intervention_id = ${i}`) as unknown as [{ n: number }];
      const [tenant] = await tx`SELECT name FROM tenants WHERE id = ${u.tenantId}`;
      const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "");
      const dt = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium", timeStyle: "short" }) : "");
      const photos: ReportData["photos"] = [];
      for (const p of det.photos.slice(0, 6)) {
        if (p.mime_type === "image/webp") continue; // non intégrable : reste téléchargeable
        photos.push({ caption: String(p.caption ?? p.filename), bytes: new Uint8Array(await getObject(String(p.storage_key))), kind: p.mime_type === "image/png" ? "png" : "jpg" });
      }
      const data: ReportData = {
        title: `${t("bio.pv.title")} ${itv.code} — ${itv.title}`, reportNo: n, generatedAt: dt(new Date()), tenantName: String(tenant?.name ?? ""),
        status: String(itv.status), statusLabel: t(`enums.interventionStatus.${itv.status}`), draft: itv.status !== "validee",
        fields: [
          [t("fields.project_id"), `${itv.project_code} — ${itv.project_title}`], [t("bio.pv.client"), String(itv.client_name ?? "")],
          [t("fields.site_id"), String(itv.site_name ?? "")], [t("fields.types"), (itv.types as string[]).map((x) => t(`enums.interventionType.${x}`)).join(", ")],
          [t("bio.pv.dates"), [d(itv.started_on), d(itv.ended_on)].filter(Boolean).join(" → ")], [t("fields.lead_id"), String(itv.lead_name ?? "")],
          [t("fields.co_workers"), String(itv.co_workers ?? "")], [t("fields.duration_hours"), itv.duration_hours ? `${Number(itv.duration_hours)} h` : ""],
          [t("bio.pv.technicalResult"), itv.result ? t(`enums.interventionResult.${itv.result}`) : t("bio.pv.none")],
          [t("bio.pv.quality"), itv.validated_at ? `${t("bio.pv.validatedBy")} ${itv.validator_name} · ${dt(itv.validated_at)}` : t("bio.pv.notValidated")],
          [t("bio.pv.clinical"), `${t(`enums.authorizationStatus.${itv.authorization_status}`)}${itv.authorized_at ? ` · ${itv.authorizer_name} · ${dt(itv.authorized_at)}` : ""}${itv.client_signatory ? ` · ${t("fields.client_signatory")} : ${itv.client_signatory}` : ""}`],
        ],
        sections: [
          ...(det.equipment.length ? [{ title: t("bio.pv.equipment"), table: {
            header: [t("fields.code"), t("fields.designation"), t("fields.manufacturer"), t("fields.model"), t("fields.serial_number")], widths: [2, 4, 2.5, 2.5, 2.5],
            rows: det.equipment.map((e) => [e.code, e.designation, e.manufacturer, e.model, e.serial_number].map((x) => String(x ?? ""))) } }] : []),
          ...(itv.work_done ? [{ title: t("fields.work_done"), text: String(itv.work_done) }] : []),
          ...(det.measurements.length ? [{ title: t("bio.pv.measurements"), table: {
            header: [t("fields.label"), t("fields.value"), t("bio.pv.criterion"), t("fields.criterion_source"), t("bio.pv.compliance")], widths: [3.5, 2, 2.5, 3, 1.6],
            rows: det.measurements.map((m) => [
              `${m.label}${m.equipment_code ? ` (${m.equipment_code})` : ""}`, `${Number(m.value)} ${m.unit ?? ""}`,
              m.min_value === null && m.max_value === null ? t("bio.pv.noCriterion") : `${m.min_value !== null ? `>= ${Number(m.min_value)}` : ""} ${m.max_value !== null ? `<= ${Number(m.max_value)}` : ""}`.trim(),
              String(m.criterion_source ?? ""), m.compliant === null ? "—" : m.compliant ? t("bio.pv.ok") : t("bio.pv.ko"),
            ]) } }] : []),
          ...(det.parts.length ? [{ title: t("bio.pv.parts"), table: { header: [t("fields.reference"), t("fields.designation"), t("fields.quantity")], widths: [2, 5, 1.5],
            rows: det.parts.map((p) => [String(p.reference), String(p.designation), `${-Number(p.quantity)} ${p.unit ?? ""}`]) } }] : []),
          ...(det.reservations.length ? [{ title: t("bio.pv.reservations"), table: { header: [t("fields.title"), t("bio.pv.blocking"), t("fields.status"), t("fields.lift_evidence")], widths: [5, 1.5, 1.8, 4],
            rows: det.reservations.map((x) => [`${x.title}${x.equipment_code ? ` (${x.equipment_code})` : ""}`, x.is_blocking ? t("common.yes") : t("common.no"),
              t(`enums.reservationStatus.${x.status}`), String(x.lift_evidence ?? "")]) } }] : []),
          ...(det.attendees.length ? [{ title: t("bio.pv.attendees"), table: { header: [t("fields.full_name"), t("fields.job_title"), t("fields.organization")], widths: [3, 3, 3],
            rows: det.attendees.map((a) => [a.full_name, a.job_title, a.organization].map((x) => String(x ?? ""))) } }] : []),
          ...(itv.recommendations ? [{ title: t("fields.recommendations"), text: String(itv.recommendations) }] : []),
          { title: t("bio.pv.disclaimerTitle"), text: t("bio.pv.disclaimer") },
        ],
        signatures: det.signatures.map((s) => ({ label: `${s.signer_name} (${t(`enums.signerRole.${s.signer_role}`)}) · ${dt(s.signed_at)}`,
          png: new Uint8Array(Buffer.from(String(s.image_png).split(",")[1]!, "base64")) })),
        photos,
        footer: `${itv.code} · PV ${n} · ${t(`enums.interventionStatus.${itv.status}`)} · ${dt(new Date())}`,
      };
      const pdf = await renderInterventionReport(data);
      const docId = await storeDocument(tx, u.tenantId, pdf, `PV-${itv.code}-v${n}.pdf`, "application/pdf", "pv_intervention");
      if (!docId) return null;
      await tx`INSERT INTO intervention_reports (tenant_id, intervention_id, report_no, document_id, intervention_status)
               VALUES (${u.tenantId}, ${i}, ${n}, ${docId}, ${itv.status})`;
      return { docId, projectId: String(itv.project_id), n: String(n) };
    });
    if (!r) return { error: "errors.forbidden" };
    revalidateBio(r.projectId, i);
    return { ok: true, data: { documentId: r.docId, reportNo: r.n } };
  } catch (e) {
    return mapError(e);
  }
}
