"use server";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import type { Tx } from "@/lib/db";
import { autoMap, detectHeaderRow } from "@/lib/domain/data-io";
import { IO_KINDS, fieldLabel, ioFields, ioMatchFields, ioOptions, isIoKind, rowToValues, valuesToForm, type IoKind, type RowCheck } from "@/lib/data-io/engine";
import { RECORD_DEFS, formDataToRecord, type FieldSpec } from "@/lib/records/defs";
import { readSpreadsheet } from "@/lib/spreadsheet";
import { MAX_UPLOAD_BYTES, detectKind, getObject, putObject } from "@/lib/storage";
import { saveRecordAction } from "./records";
import { mapError, zodFieldErrors } from "./result";

export type ImportPreview = {
  documentId: string; filename: string; sheets: string[]; sheet: string; headerRow: number;
  header: string[]; mapping: Record<string, number>;
  fields: { name: string; label: string; required: boolean }[];
  rows: (RowCheck & { messages: string[] })[]; total: number; valid: number;
};
type PreviewResult = { ok: true; preview: ImportPreview } | { ok: false; error: string };
export type ImportResult = { ok: true; created: number; failed: { line: number; message: string }[] } | { ok: false; error: string };

const ctxSchema = z.object({ projectId: z.uuid().optional() });
const optsSchema = z.object({
  /** Réimporter un fichier déjà importé (confirmation explicite). */
  force: z.boolean().optional(),
  sheet: z.string().max(200).nullish(),
  headerRow: z.number().int().min(0).max(5000).optional(),
  mapping: z.record(z.string().max(80), z.number().int().min(0).max(300)).optional(),
});

async function guard(kind: string) {
  if (!isIoKind(kind) || !IO_KINDS[kind].importable) throw new Error("FORBIDDEN");
  return requireCapability(RECORD_DEFS[kind].capability);
}

/** Lignes par import générique (une transaction par ligne, mêmes contrôles que le formulaire). */
const MAX_IMPORT_ROWS = 2000;

async function analyse(tx: Tx, kind: IoKind, documentId: string, opts: z.infer<typeof optsSchema>, ctx: z.infer<typeof ctxSchema>): Promise<PreviewResult & { all?: (RowCheck & { messages: string[] })[]; fields?: FieldSpec[] }> {
  const t = await getTranslations();
  const [doc] = await tx`SELECT filename, storage_key FROM documents WHERE id = ${documentId}`;
  if (!doc) return { ok: false, error: "errors.forbidden" };
  const filename = String(doc.filename);
  const sheets = await readSpreadsheet(filename.toLowerCase().endsWith(".csv") ? "csv" : "xlsx", await getObject(String(doc.storage_key)));
  const sheet = sheets.find((s) => s.name === opts.sheet) ?? sheets.find((s) => s.rows.length > 1) ?? sheets[0];
  if (!sheet || sheet.rows.length < 2) return { ok: false, error: "dataIo.err.empty" };
  const fields = ioFields(kind, { projectFixed: !!ctx.projectId });
  const match = ioMatchFields(fields, t);
  const headerRow = opts.headerRow ?? detectHeaderRow(sheet.rows, match);
  const header = (sheet.rows[headerRow] ?? []).map((c) => String(c ?? ""));
  const mapping = opts.mapping ?? autoMap(header, match);
  const options = await ioOptions(tx, fields, { projectId: ctx.projectId });
  const def = RECORD_DEFS[kind];
  const filled = sheet.rows.slice(headerRow + 1).map((cells, i) => ({ cells, line: headerRow + i + 2 }))
    .filter(({ cells }) => cells.some((c) => c !== null && c !== undefined && String(c).trim() !== ""));
  // Au-delà de la limite, le fichier est refusé (auparavant les lignes en trop étaient ignorées sans le dire)
  if (filled.length > MAX_IMPORT_ROWS) return { ok: false, error: "dataIo.err.tooMany" };
  const all = filled
    .map(({ cells, line }) => {
      const r = rowToValues(fields, cells, mapping, options, t, line);
      // Même validation que le formulaire (champs obligatoires, longueurs, formats)
      const parsed = def.schema.safeParse(formDataToRecord(def.fields as FieldSpec[], valuesToForm(r.values, ctx.projectId ? { project_id: ctx.projectId } : {})));
      const fe = parsed.success ? {} : zodFieldErrors(parsed.error);
      const errors = [...r.errors, ...Object.keys(fe).filter((k) => !r.errors.some((e) => e.field === k)).map((k) => ({ field: k, code: "invalid" }))];
      const lab = (name: string) => { const f = fields.find((x) => x.name === name); return f ? fieldLabel(f, t) : name; };
      return { ...r, errors, messages: errors.map((e) => `${lab(e.field)} : ${t(`dataIo.err.${e.code}`)}`) };
    });
  return {
    ok: true, all, fields,
    preview: {
      documentId, filename, sheets: sheets.map((s) => s.name), sheet: sheet.name, headerRow, header, mapping,
      fields: fields.map((f) => ({ name: f.name, label: fieldLabel(f, t), required: !!f.required })),
      rows: all.slice(0, 100), total: all.length, valid: all.filter((r) => r.errors.length === 0).length,
    },
  };
}

/** Étape 1 : dépôt du fichier (conservé comme document, provenance) puis aperçu avec association automatique des colonnes. */
export async function uploadDataFileAction(kind: string, ctx: z.input<typeof ctxSchema>, form: FormData): Promise<PreviewResult> {
  try {
    await guard(kind);
    const c = ctxSchema.parse(ctx);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "dataIo.err.badFile" };
    if (file.size > MAX_UPLOAD_BYTES) return { ok: false, error: "dataIo.err.tooLarge" };
    const buf = Buffer.from(await file.arrayBuffer());
    const filename = path.basename(file.name).slice(0, 300);
    const type = detectKind(filename, buf);
    if (type !== "xlsx" && type !== "csv") return { ok: false, error: "dataIo.err.badFile" };
    return await dbAsCurrentUser(async (tx, u) => {
      const { key, hash } = await putObject(u.tenantId, buf);
      await tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
        VALUES (${randomUUID()}, ${u.tenantId}, ${filename}, ${type === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv"},
          ${buf.length}, ${hash}, ${key}, ${`import_${kind}`.slice(0, 60)}) ON CONFLICT (tenant_id, sha256) DO NOTHING`;
      const [doc] = await tx`SELECT id FROM documents WHERE sha256 = ${hash}`;
      if (!doc) return { ok: false as const, error: "errors.forbidden" };
      const r = await analyse(tx, kind as IoKind, String(doc.id), {}, c);
      return r.ok ? { ok: true as const, preview: r.preview } : r;
    });
  } catch (e) {
    return { ok: false, error: mapError(e)?.error ?? "errors.generic" };
  }
}

/** Aperçu recalculé après changement de feuille, de ligne d'en-tête ou d'association des colonnes. */
export async function previewDataImportAction(kind: string, documentId: string, opts: z.input<typeof optsSchema>, ctx: z.input<typeof ctxSchema>): Promise<PreviewResult> {
  try {
    await guard(kind);
    const r = await dbAsCurrentUser((tx) => analyse(tx, kind as IoKind, z.uuid().parse(documentId), optsSchema.parse(opts), ctxSchema.parse(ctx)));
    return r.ok ? { ok: true, preview: r.preview } : r;
  } catch (e) {
    return { ok: false, error: mapError(e)?.error ?? "errors.generic" };
  }
}

/**
 * Étape 2 : création des lignes valides, une par une, par la même action que le formulaire
 * (validation serveur, permissions, RLS, historique). Les lignes en erreur sont ignorées et listées.
 */
export async function confirmDataImportAction(kind: string, documentId: string, opts: z.input<typeof optsSchema>, ctx: z.input<typeof ctxSchema>): Promise<ImportResult> {
  try {
    const u = await guard(kind);
    if (!can(u.role, RECORD_DEFS[kind as IoKind].capability)) return { ok: false, error: "errors.forbidden" };
    const c = ctxSchema.parse(ctx);
    const docId = z.uuid().parse(documentId);
    const o = optsSchema.parse(opts);
    const r = await dbAsCurrentUser((tx) => analyse(tx, kind as IoKind, docId, o, c));
    if (!r.ok || !r.all) return r.ok ? { ok: false, error: "errors.generic" } : r;
    // Un import par fichier, type et projet : un nouvel essai ne recrée pas les lignes sans confirmation explicite
    const claim = await dbAsCurrentUser(async (tx, cu) => {
      const pid = c.projectId ?? null;
      const [ins] = await tx`INSERT INTO data_imports (tenant_id, document_id, kind, project_id) VALUES (${cu.tenantId}, ${docId}, ${kind}, ${pid})
        ON CONFLICT DO NOTHING RETURNING id`;
      if (ins) return { id: String(ins.id) };
      const [ex] = await tx`SELECT id, status, started_at > now() - interval '30 minutes' AS recent FROM data_imports
        WHERE document_id = ${docId} AND kind = ${kind} AND project_id IS NOT DISTINCT FROM ${pid}::uuid FOR UPDATE`;
      if (!ex) return { error: "errors.generic" };
      if (ex.status === "en_cours" && ex.recent) return { error: "dataIo.err.inProgress" };
      if (ex.status === "termine" && !o.force) return { error: "dataIo.err.alreadyImported" };
      await tx`UPDATE data_imports SET status = 'en_cours', started_at = now(), finished_at = NULL WHERE id = ${ex.id}`;
      return { id: String(ex.id) };
    });
    if (!("id" in claim) || !claim.id) return { ok: false, error: ("error" in claim && claim.error) || "errors.generic" };
    const t = await getTranslations();
    let created = 0;
    const failed: { line: number; message: string }[] = [];
    try {
      for (const row of r.all) {
        if (row.errors.length) { failed.push({ line: row.line, message: row.messages.join(" · ") }); continue; }
        const res = await saveRecordAction(kind as IoKind, {}, valuesToForm(row.values, c.projectId ? { project_id: c.projectId } : {}));
        if (res?.ok) created++;
        else failed.push({ line: row.line, message: res?.error ? t(res.error) : t("errors.generic") });
      }
    } finally {
      await dbAsCurrentUser((tx) => tx`UPDATE data_imports SET status = 'termine', finished_at = now(),
        created_count = created_count + ${created}, failed_count = ${failed.length} WHERE id = ${claim.id}`);
    }
    return { ok: true, created, failed: failed.slice(0, 200) };
  } catch (e) {
    return { ok: false, error: mapError(e)?.error ?? "errors.generic" };
  }
}
