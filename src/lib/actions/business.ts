"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import { proposeMatches } from "@/lib/domain/business";
import { OPP_STAGES, type ProjectType } from "@/lib/domain/enums";
import { PROJECT_TEMPLATES } from "@/lib/domain/projects";
import { COLUMN_KEYS, detectColumns, extractLines, readCsv, readXlsx, type ExtractedLine, type Mapping, type SheetRow } from "@/lib/import/quote-sheet";
import { MAX_UPLOAD_BYTES, MIME, detectUploadKind, sha256, storage } from "@/lib/storage";
import { mapError, type ActionState } from "./result";

const uuid = z.uuid();

function touch(oppId: string) {
  revalidatePath(`/business/${oppId}`);
  revalidatePath("/business");
}

/** Changement d'étape avec motif (contrôle et historique en base). */
export async function changeOpportunityStageAction(id: string, stage: string, reason: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const s = z.enum(OPP_STAGES).parse(stage);
    const r = z.string().trim().max(2000).parse(reason);
    const res = await dbAsCurrentUser(async (tx) => {
      await tx`SELECT set_config('app.reason', ${r}, true)`;
      return tx`UPDATE opportunities SET stage = ${s} WHERE id = ${uuid.parse(id)}`;
    });
    if (res.count === 0) return { error: "errors.forbidden" };
    touch(id);
    revalidatePath("/today");
    return { ok: true };
  } catch (e) {
    const msg = (e as Error)?.message ?? "";
    if (/Motif obligatoire/.test(msg)) return { error: "business.errors.reasonRequired" };
    if (/Transition interdite/.test(msg)) return { error: "business.errors.transition" };
    return mapError(e);
  }
}

/** Conversion idempotente opportunité gagnée → projet (fonction SQL atomique). */
export async function convertOpportunityAction(id: string): Promise<ActionState> {
  try {
    await requireCapability("projects.create");
    const projectId = await dbAsCurrentUser(async (tx) => {
      const [o] = await tx`SELECT project_type FROM opportunities WHERE id = ${uuid.parse(id)}`;
      if (!o) throw Object.assign(new Error("forbidden"), { code: "42501" });
      const hidden = PROJECT_TEMPLATES[o.project_type as ProjectType]?.hiddenTabs ?? [];
      const [r] = await tx`SELECT app.convert_opportunity(${id}, ${hidden}) AS p`;
      return r!.p as string;
    });
    touch(id);
    revalidatePath("/projects");
    return { ok: true, data: { projectId } };
  } catch (e) {
    if (/gagnée/.test((e as Error)?.message ?? "")) return { error: "business.errors.notWon" };
    return mapError(e);
  }
}

// ---------------------------------------------------------------------------
// Import de devis (XLSX/CSV avec aperçu ; PDF conservé, saisie manuelle)
// ---------------------------------------------------------------------------
export type ImportPreview = {
  documentId: string;
  filename: string;
  kind: "xlsx" | "csv" | "pdf";
  headerRow: number | null;
  headers: string[];
  mapping: Mapping;
  lines: ExtractedLine[];
  alreadyImported: string | null;
};
export type ImportState = (ActionState & { preview?: ImportPreview }) | undefined;

async function parseDocument(bytes: Uint8Array, kind: "xlsx" | "csv" | "pdf"): Promise<SheetRow[]> {
  if (kind === "xlsx") return readXlsx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  if (kind === "csv") return readCsv(new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, ""));
  return [];
}

function buildPreview(rows: SheetRow[], override?: { headerRow: number; mapping: Mapping }) {
  const det = override
    ? { headerIndex: Math.max(0, rows.findIndex((r) => r.row === override.headerRow)), mapping: override.mapping }
    : detectColumns(rows);
  if (!det) return { headerRow: null, headers: [] as string[], mapping: {} as Mapping, lines: [] as ExtractedLine[] };
  const header = rows[det.headerIndex]!;
  return { headerRow: header.row, headers: header.cells.map((c) => c.trim()), mapping: det.mapping, lines: extractLines(rows, det.headerIndex, det.mapping) };
}

const mappingSchema = z.object(Object.fromEntries(COLUMN_KEYS.map((k) => [k, z.number().int().min(0).max(200).optional()]))) as z.ZodType<Mapping>;

/** Étape 1 : dépôt du fichier (original conservé, dédoublonné par empreinte) et aperçu de l'extraction. */
export async function previewQuoteImportAction(_prev: ImportState, form: FormData): Promise<ImportState> {
  try {
    await requireCapability("business.edit");
    const opportunityId = uuid.parse(form.get("opportunity_id"));
    const rfqId = uuid.parse(form.get("rfq_id"));
    const existingDoc = form.get("document_id");
    let documentId: string, filename: string, kind: "xlsx" | "csv" | "pdf", bytes: Uint8Array;

    if (typeof existingDoc === "string" && existingDoc) {
      // Ré-analyse avec une correspondance de colonnes corrigée
      const doc = await dbAsCurrentUser((tx) => tx`SELECT id, filename, mime_type, storage_key FROM documents WHERE id = ${uuid.parse(existingDoc)} AND opportunity_id = ${opportunityId}`);
      if (!doc[0]) return { error: "errors.forbidden" };
      documentId = doc[0].id; filename = doc[0].filename;
      kind = (Object.entries(MIME).find(([, m]) => m === doc[0]!.mime_type)?.[0] ?? "csv") as typeof kind;
      bytes = await storage().get(doc[0].storage_key);
    } else {
      const file = form.get("file");
      if (!(file instanceof File) || file.size === 0) return { error: "business.import.noFile" };
      if (file.size > MAX_UPLOAD_BYTES) return { error: "business.import.tooLarge" };
      bytes = new Uint8Array(await file.arrayBuffer());
      filename = file.name.replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 255) || "devis";
      const k = detectUploadKind(filename, bytes);
      if (!k) return { error: "business.import.badType" };
      kind = k;
      const hash = sha256(bytes);
      documentId = await dbAsCurrentUser(async (tx, u) => {
        const [found] = await tx`SELECT id FROM documents WHERE opportunity_id = ${opportunityId} AND sha256 = ${hash}`;
        if (found) return found.id as string;
        const key = `${u.tenantId}/${hash}`;
        await storage().put(key, bytes);
        const newId = randomUUID();
        await tx`INSERT INTO documents (id, tenant_id, opportunity_id, filename, mime_type, size_bytes, sha256, storage_key)
                 VALUES (${newId}, ${u.tenantId}, ${opportunityId}, ${filename}, ${MIME[k]}, ${bytes.byteLength}, ${hash}, ${key})`;
        return newId;
      });
    }
    const already = await dbAsCurrentUser((tx) => tx`SELECT id FROM supplier_quotes WHERE rfq_id = ${rfqId} AND document_id = ${documentId}`);
    const rows = await parseDocument(bytes, kind);
    const rawMapping = form.get("mapping");
    const headerRow = Number(form.get("header_row") ?? 0);
    const override = typeof rawMapping === "string" && rawMapping && headerRow > 0
      ? { headerRow, mapping: mappingSchema.parse(JSON.parse(rawMapping)) } : undefined;
    const p = kind === "pdf" ? { headerRow: null, headers: [], mapping: {}, lines: [] } : buildPreview(rows, override);
    revalidatePath(`/business/${opportunityId}`);
    return { ok: true, preview: { documentId, filename, kind, ...p, alreadyImported: already[0]?.id ?? null } };
  } catch (e) {
    return mapError(e);
  }
}

/**
 * Étape 2 : création du devis et de ses lignes. L'extraction est refaite côté serveur à partir de
 * l'original (les lignes du navigateur ne sont pas réutilisées). Réimport du même fichier = même devis.
 */
export async function commitQuoteImportAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const opportunityId = uuid.parse(form.get("opportunity_id"));
    const rfqId = uuid.parse(form.get("rfq_id"));
    const documentId = uuid.parse(form.get("document_id"));
    const supplierId = uuid.parse(form.get("supplier_org_id"));
    const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).parse(form.get("currency"));
    const fx = z.string().trim().transform((v) => v.replace(",", ".")).pipe(z.string().regex(/^\d{1,10}(\.\d{1,8})?$/)).parse(form.get("fx_rate") ?? "1");
    const fxDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().or(z.literal("")).transform((v) => v || null).parse(form.get("fx_date"));
    const fxSource = z.string().trim().max(200).nullish().transform((v) => v || null).parse(form.get("fx_source"));
    const reference = z.string().trim().max(200).nullish().transform((v) => v || null).parse(form.get("reference"));
    const excluded = new Set(form.getAll("exclude").map(Number));
    const rawMapping = form.get("mapping");
    const headerRow = Number(form.get("header_row") ?? 0);

    const quoteId = await dbAsCurrentUser(async (tx, u) => {
      const [doc] = await tx`SELECT id, mime_type, storage_key FROM documents WHERE id = ${documentId} AND opportunity_id = ${opportunityId}`;
      if (!doc) throw Object.assign(new Error("forbidden"), { code: "42501" });
      const [existing] = await tx`SELECT id FROM supplier_quotes WHERE rfq_id = ${rfqId} AND document_id = ${documentId}`;
      if (existing) return existing.id as string;
      const kind = (Object.entries(MIME).find(([, m]) => m === doc.mime_type)?.[0] ?? "csv") as "xlsx" | "csv" | "pdf";
      const rows = await parseDocument(await storage().get(doc.storage_key), kind);
      const override = typeof rawMapping === "string" && rawMapping && headerRow > 0
        ? { headerRow, mapping: mappingSchema.parse(JSON.parse(rawMapping)) } : undefined;
      const lines = kind === "pdf" ? [] : buildPreview(rows, override).lines.filter((l) => !excluded.has(l.source_row));
      const qid = randomUUID();
      await tx`INSERT INTO supplier_quotes ${tx({
        id: qid, tenant_id: u.tenantId, opportunity_id: opportunityId, rfq_id: rfqId, supplier_org_id: supplierId, reference,
        currency, fx_rate: fx, fx_date: fxDate, fx_source: fxSource, source_kind: kind, document_id: documentId,
      })}`;
      for (const [i, l] of lines.entries()) {
        await tx`INSERT INTO quote_lines ${tx({
          tenant_id: u.tenantId, opportunity_id: opportunityId, quote_id: qid, line_no: i + 1, reference: l.reference, designation: l.designation,
          quantity: l.quantity, unit: l.unit, unit_price: l.unit_price, discount_pct: l.discount_pct, tax_rate_pct: l.tax_rate_pct,
          is_option: l.is_option, is_accessory: l.is_accessory, source_row: l.source_row, source_text: l.source_text, confidence: l.confidence.toFixed(2),
        })}`;
      }
      // Fournisseur marqué « a répondu » dans la consultation
      await tx`INSERT INTO rfq_suppliers (tenant_id, opportunity_id, rfq_id, supplier_org_id, status)
               VALUES (${u.tenantId}, ${opportunityId}, ${rfqId}, ${supplierId}, 'repondu')
               ON CONFLICT (rfq_id, supplier_org_id) DO UPDATE SET status = 'repondu'`;
      return qid;
    });
    revalidatePath(`/business/${opportunityId}`);
    return { ok: true, data: { quoteId } };
  } catch (e) {
    return mapError(e);
  }
}

// ---------------------------------------------------------------------------
// Rapprochement
// ---------------------------------------------------------------------------
/** Propose des rapprochements (référence puis similarité) ; aucune validation automatique. */
export async function autoMatchAction(rfqId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const { oppId, created } = await dbAsCurrentUser(async (tx, u) => {
      const [rfq] = await tx`SELECT opportunity_id FROM rfqs WHERE id = ${uuid.parse(rfqId)}`;
      if (!rfq) throw Object.assign(new Error("forbidden"), { code: "42501" });
      const reqs = await tx`SELECT id, reference, designation FROM requirements WHERE rfq_id = ${rfqId}`;
      const lines = await tx`SELECT l.id, l.quote_id, l.reference, l.designation, l.is_option, l.is_accessory
                             FROM quote_lines l JOIN supplier_quotes q ON q.id = l.quote_id WHERE q.rfq_id = ${rfqId} AND q.status <> 'ecarte'`;
      const existing = await tx`SELECT m.quote_line_id, m.requirement_id, m.status FROM comparison_matches m JOIN requirements r ON r.id = m.requirement_id WHERE r.rfq_id = ${rfqId}`;
      const matched = new Set(existing.filter((m) => m.status !== "rejete").map((m) => m.quote_line_id as string));
      const rejected = new Set(existing.filter((m) => m.status === "rejete").map((m) => `${m.requirement_id}|${m.quote_line_id}`));
      const props = proposeMatches(reqs as never, lines as never, matched).filter((p) => !rejected.has(`${p.requirement_id}|${p.quote_line_id}`));
      let n = 0;
      for (const p of props) {
        const r = await tx`INSERT INTO comparison_matches (tenant_id, opportunity_id, requirement_id, quote_line_id, method, confidence)
                           VALUES (${u.tenantId}, ${rfq.opportunity_id}, ${p.requirement_id}, ${p.quote_line_id}, ${p.method}, ${p.confidence.toFixed(2)})
                           ON CONFLICT DO NOTHING`;
        n += r.count;
      }
      return { oppId: rfq.opportunity_id as string, created: n };
    });
    touch(oppId);
    return { ok: true, data: { created: String(created) } };
  } catch (e) {
    return mapError(e);
  }
}

export async function setMatchStatusAction(matchId: string, status: "valide" | "rejete"): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const s = z.enum(["valide", "rejete"]).parse(status);
    const res = await dbAsCurrentUser((tx) => tx`UPDATE comparison_matches SET status = ${s} WHERE id = ${uuid.parse(matchId)} RETURNING opportunity_id`);
    if (res.count === 0) return { error: "errors.forbidden" };
    touch(res[0]!.opportunity_id);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/** Rattachement manuel (validé d'emblée : décision humaine). */
export async function manualMatchAction(requirementId: string, quoteLineId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const oppId = await dbAsCurrentUser(async (tx, u) => {
      const [r] = await tx`SELECT opportunity_id FROM requirements WHERE id = ${uuid.parse(requirementId)}`;
      if (!r) throw Object.assign(new Error("forbidden"), { code: "42501" });
      await tx`DELETE FROM comparison_matches WHERE quote_line_id = ${uuid.parse(quoteLineId)} AND status = 'rejete' AND requirement_id = ${requirementId}`;
      await tx`INSERT INTO comparison_matches (tenant_id, opportunity_id, requirement_id, quote_line_id, method, status)
               VALUES (${u.tenantId}, ${r.opportunity_id}, ${requirementId}, ${quoteLineId}, 'manuel', 'valide')`;
      return r.opportunity_id as string;
    });
    touch(oppId);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

// ---------------------------------------------------------------------------
// Offres
// ---------------------------------------------------------------------------
/** Nouvelle version (brouillon), éventuellement copiée d'une version existante. */
export async function newProposalVersionAction(opportunityId: string, fromVersionId: string | null): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const id = randomUUID();
    await dbAsCurrentUser(async (tx, u) => {
      const [o] = await tx`SELECT title, currency FROM opportunities WHERE id = ${uuid.parse(opportunityId)}`;
      if (!o) throw Object.assign(new Error("forbidden"), { code: "42501" });
      const [{ n }] = (await tx`SELECT coalesce(max(version_no), 0) + 1 AS n FROM proposal_versions WHERE opportunity_id = ${opportunityId}`) as unknown as [{ n: number }];
      const [src] = fromVersionId ? await tx`SELECT title, currency, validity_date, notes FROM proposal_versions WHERE id = ${uuid.parse(fromVersionId)} AND opportunity_id = ${opportunityId}` : [];
      await tx`INSERT INTO proposal_versions ${tx({
        id, tenant_id: u.tenantId, opportunity_id: opportunityId, version_no: n,
        title: src?.title ?? `Offre — ${o.title}`.slice(0, 300), currency: src?.currency ?? o.currency,
        validity_date: src?.validity_date ?? null, notes: src?.notes ?? null,
      })}`;
      if (src) {
        await tx`INSERT INTO proposal_lines (tenant_id, opportunity_id, version_id, line_no, category, label, quantity, unit_cost, cost_currency, fx_rate, margin_pct, quote_line_id, requirement_id)
                 SELECT tenant_id, opportunity_id, ${id}, line_no, category, label, quantity, unit_cost, cost_currency, fx_rate, margin_pct, quote_line_id, requirement_id
                 FROM proposal_lines WHERE version_id = ${fromVersionId}`;
      }
    });
    touch(opportunityId);
    return { ok: true, data: { id } };
  } catch (e) {
    return mapError(e);
  }
}

/** Validation (direction) : totaux figés en base ; les versions antérieures validées/envoyées sont remplacées. */
export async function validateProposalAction(versionId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const oppId = await dbAsCurrentUser(async (tx) => {
      const [v] = await tx`UPDATE proposal_versions SET status = 'validee' WHERE id = ${uuid.parse(versionId)} AND status = 'brouillon' RETURNING opportunity_id, version_no`;
      if (!v) throw Object.assign(new Error("forbidden"), { code: "42501" });
      await tx`UPDATE proposal_versions SET status = 'remplacee' WHERE opportunity_id = ${v.opportunity_id} AND version_no < ${v.version_no} AND status IN ('validee','envoyee')`;
      return v.opportunity_id as string;
    });
    touch(oppId);
    return { ok: true };
  } catch (e) {
    const msg = (e as Error)?.message ?? "";
    if (/direction/.test(msg)) return { error: "business.errors.validateRole" };
    if (/sans ligne/.test(msg)) return { error: "business.errors.emptyProposal" };
    return mapError(e);
  }
}

export async function markProposalSentAction(versionId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const res = await dbAsCurrentUser((tx) => tx`UPDATE proposal_versions SET status = 'envoyee' WHERE id = ${uuid.parse(versionId)} AND status = 'validee' RETURNING opportunity_id`);
    if (res.count === 0) return { error: "errors.forbidden" };
    touch(res[0]!.opportunity_id);
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/**
 * Reprise d'un devis dans le chiffrage (sans double saisie) : une ligne « achat » par ligne de devis
 * rattachée et validée (prix net de remise, devise et taux du devis), + fret et droits estimés.
 */
export async function addQuoteToProposalAction(versionId: string, quoteId: string, marginPct: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const margin = z.string().trim().transform((v) => v.replace(",", ".")).pipe(z.string().regex(/^-?\d{1,4}(\.\d{1,2})?$/)).parse(marginPct);
    const oppId = await dbAsCurrentUser(async (tx, u) => {
      const [v] = await tx`SELECT pv.opportunity_id, pv.currency, pv.status, o.currency AS opp_currency
                           FROM proposal_versions pv JOIN opportunities o ON o.id = pv.opportunity_id WHERE pv.id = ${uuid.parse(versionId)}`;
      const [q] = await tx`SELECT q.*, s.name AS supplier FROM supplier_quotes q JOIN organizations s ON s.id = q.supplier_org_id WHERE q.id = ${uuid.parse(quoteId)}`;
      if (!v || !q || q.opportunity_id !== v.opportunity_id) throw Object.assign(new Error("forbidden"), { code: "42501" });
      if (v.currency !== v.opp_currency) throw new Error("CURRENCY");
      const [dup] = await tx`SELECT 1 FROM proposal_lines pl JOIN quote_lines l ON l.id = pl.quote_line_id WHERE pl.version_id = ${versionId} AND l.quote_id = ${quoteId} LIMIT 1`;
      if (dup) throw new Error("ALREADY");
      const lines = await tx`SELECT l.id, l.designation, l.reference, l.quantity, l.unit_price, l.discount_pct, m.requirement_id
                             FROM quote_lines l JOIN comparison_matches m ON m.quote_line_id = l.id AND m.status = 'valide'
                             WHERE l.quote_id = ${quoteId} AND NOT l.is_option ORDER BY l.line_no`;
      if (lines.length === 0) throw new Error("NO_LINES");
      const [{ n }] = (await tx`SELECT coalesce(max(line_no), 0) AS n FROM proposal_lines WHERE version_id = ${versionId}`) as unknown as [{ n: number }];
      let no = Number(n);
      const base = { tenant_id: u.tenantId, opportunity_id: v.opportunity_id, version_id: versionId, margin_pct: margin };
      for (const l of lines) {
        const [{ net }] = (await tx`SELECT round(${l.unit_price}::numeric * (1 - ${l.discount_pct}::numeric / 100), 4) AS net`) as unknown as [{ net: string }];
        await tx`INSERT INTO proposal_lines ${tx({
          ...base, line_no: ++no, category: "achat", label: `${l.designation}${l.reference ? ` (${l.reference})` : ""} — ${q.supplier}`.slice(0, 1000),
          quantity: l.quantity, unit_cost: net, cost_currency: q.currency, fx_rate: q.fx_rate, quote_line_id: l.id, requirement_id: l.requirement_id,
        })}`;
      }
      if (Number(q.freight_amount) > 0) {
        await tx`INSERT INTO proposal_lines ${tx({ ...base, line_no: ++no, category: "fret", label: `Fret — ${q.supplier}${q.incoterm ? ` (${q.incoterm})` : ""}`, quantity: "1", unit_cost: q.freight_amount, cost_currency: q.currency, fx_rate: q.fx_rate })}`;
      }
      if (Number(q.customs_rate_pct) > 0) {
        const [{ duty }] = (await tx`SELECT round(sum(quantity * unit_cost * fx_rate) * ${q.customs_rate_pct}::numeric / 100, 2) AS duty
                                     FROM proposal_lines WHERE version_id = ${versionId} AND quote_line_id IN (SELECT id FROM quote_lines WHERE quote_id = ${quoteId})`) as unknown as [{ duty: string }];
        await tx`INSERT INTO proposal_lines ${tx({ ...base, line_no: ++no, category: "douane", label: `Droits et taxes estimés ${q.customs_rate_pct} % — ${q.supplier}`, quantity: "1", unit_cost: duty, cost_currency: v.currency, fx_rate: "1" })}`;
      }
      return v.opportunity_id as string;
    });
    touch(oppId);
    return { ok: true };
  } catch (e) {
    const msg = (e as Error)?.message ?? "";
    if (msg === "CURRENCY") return { error: "business.errors.currency" };
    if (msg === "NO_LINES") return { error: "business.errors.noValidatedLines" };
    if (msg === "ALREADY") return { error: "business.errors.alreadyAdded" };
    if (/immuable/.test(msg)) return { error: "business.errors.immutable" };
    return mapError(e);
  }
}
