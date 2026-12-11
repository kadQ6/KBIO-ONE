"use server";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser, requireCapability } from "@/lib/auth/session";
import type { Tx } from "@/lib/db";
import { OPPORTUNITY_STAGES } from "@/lib/domain/business";
import { lineNet, proposeMatches } from "@/lib/domain/comparison";
import { proposalTotals, type CostLine } from "@/lib/domain/costing";
import { D, findRate } from "@/lib/domain/money";
import { IMPORT_FIELDS, detectMapping, parseRows, type Mapping, type ParsedLine } from "@/lib/domain/quote-import";
import { compare, loadComparisonData } from "@/lib/queries/business";
import { readSpreadsheet } from "@/lib/spreadsheet";
import { MAX_UPLOAD_BYTES, detectKind, getObject, putObject } from "@/lib/storage";
import { mapError, type ActionState } from "./result";
import { serverToday } from "@/lib/time/server";

const uuid = z.uuid();
const revalidateBiz = () => revalidatePath("/business", "layout");

/** Changement d'étape (règles en base : transitions, Go, motif, offre validée, gel après conversion). */
export async function changeOpportunityStageAction(oppId: string, stage: string, reason: string, goDecision?: string | null): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const s = z.enum(OPPORTUNITY_STAGES).parse(stage);
    const r = z.string().trim().max(1000).parse(reason ?? "");
    const go = z.enum(["go", "nogo"]).nullish().parse(goDecision || null);
    const res = await dbAsCurrentUser(async (tx) => {
      await tx`SELECT set_config('app.reason', ${r}, true)`;
      return go
        ? tx`UPDATE opportunities SET stage = ${s}, go_decision = ${go} WHERE id = ${uuid.parse(oppId)}`
        : tx`UPDATE opportunities SET stage = ${s} WHERE id = ${uuid.parse(oppId)}`;
    });
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidateBiz();
    revalidatePath("/today");
    return { ok: true };
  } catch (e) {
    const msg = (e as Error)?.message ?? "";
    if (msg.includes("Motif requis")) return { error: "business.reasonRequired" };
    if (msg.includes("Offre validée requise")) return { error: "business.offerRequired" };
    if (msg.includes("Décision Go requise")) return { error: "business.goRequired" };
    return mapError(e);
  }
}

/** Conversion idempotente en projet (fonction SQL verrouillée, exécutée sous RLS). */
export async function convertOpportunityAction(oppId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    await requireCapability("projects.create");
    const [row] = await dbAsCurrentUser((tx) => tx`SELECT app.convert_opportunity(${uuid.parse(oppId)}) AS project_id`);
    revalidateBiz();
    revalidatePath("/projects");
    return { ok: true, data: { projectId: String(row!.project_id) } };
  } catch (e) {
    return mapError(e);
  }
}

/* ---------------------------------------------------------------- Consultation */

export async function rfqSupplierStepAction(id: string, step: "sent" | "remind" | "replied" | "declined"): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const i = uuid.parse(id);
    const res = await dbAsCurrentUser((tx) => {
      switch (z.enum(["sent", "remind", "replied", "declined"]).parse(step)) {
        case "sent": return tx`UPDATE rfq_suppliers SET status = 'envoyee', sent_on = coalesce(sent_on, current_date) WHERE id = ${i}`;
        case "remind": return tx`UPDATE rfq_suppliers SET status = 'relancee', last_reminder_on = current_date, reminder_count = reminder_count + 1 WHERE id = ${i}`;
        case "replied": return tx`UPDATE rfq_suppliers SET status = 'repondu' WHERE id = ${i}`;
        case "declined": return tx`UPDATE rfq_suppliers SET status = 'decline' WHERE id = ${i}`;
      }
    });
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidateBiz();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

const DELETABLE = { requirement: "requirements", quoteLine: "quote_lines", proposalLine: "proposal_lines", rfqSupplier: "rfq_suppliers", complianceItem: "tender_compliance" } as const;

/** Suppression d'une ligne de détail (journalisée par l'audit ; offre validée protégée en base). */
export async function deleteBusinessRowAction(kind: keyof typeof DELETABLE, id: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const table = DELETABLE[z.enum(["requirement", "quoteLine", "proposalLine", "rfqSupplier", "complianceItem"]).parse(kind)];
    const res = await dbAsCurrentUser((tx) => tx`DELETE FROM ${tx(table)} WHERE id = ${uuid.parse(id)}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidateBiz();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/* ---------------------------------------------------------------- Import de devis */

export interface ImportPreview {
  documentId: string;
  filename: string;
  kind: "xlsx" | "csv" | "pdf";
  sheets: string[];
  sheet: string | null;
  headerRow: number;
  header: string[];
  mapping: Mapping;
  lines: ParsedLine[];
  total: number;
}
type PreviewResult = { ok: true; preview: ImportPreview } | { ok: false; error: string };

async function previewFromDoc(tx: Tx, documentId: string, opts: { sheet?: string | null; headerRow?: number; mapping?: Mapping }): Promise<PreviewResult> {
  const [doc] = await tx`SELECT id, filename, storage_key, mime_type FROM documents WHERE id = ${documentId}`;
  if (!doc) return { ok: false, error: "errors.forbidden" };
  const buf = await getObject(String(doc.storage_key));
  const kind = detectKind(String(doc.filename), buf);
  if (!kind) return { ok: false, error: "business.import.badFile" };
  const base = { documentId, filename: String(doc.filename), kind };
  if (kind === "pdf") return { ok: true, preview: { ...base, sheets: [], sheet: null, headerRow: 0, header: [], mapping: {}, lines: [], total: 0 } };
  const sheets = await readSpreadsheet(kind, buf);
  const sheet = sheets.find((s) => s.name === opts.sheet) ?? sheets.find((s) => s.rows.length > 0) ?? sheets[0];
  if (!sheet) return { ok: false, error: "business.import.noLines" };
  const detected = detectMapping(sheet.rows);
  const headerRow = opts.headerRow !== undefined && opts.headerRow >= 0 && opts.headerRow < sheet.rows.length ? opts.headerRow : detected.headerRow;
  const mapping = opts.mapping ?? (headerRow === detected.headerRow ? detected.mapping : detectMapping(sheet.rows.slice(headerRow, headerRow + 1)).mapping);
  const lines = parseRows(sheet.rows, headerRow, mapping, { sheet: kind === "xlsx" ? sheet.name : null, file: String(doc.filename) });
  return {
    ok: true,
    preview: {
      ...base, sheets: sheets.map((s) => s.name), sheet: sheet.name, headerRow, mapping,
      header: (sheet.rows[headerRow] ?? []).map((c) => String(c ?? "")), lines: lines.slice(0, 200), total: lines.length,
    },
  };
}

/** Étape 1 : dépôt du fichier (contrôle type/taille/signature, dédoublonnage SHA-256) puis aperçu. */
export async function uploadQuoteFileAction(oppId: string, form: FormData): Promise<PreviewResult> {
  try {
    await requireCapability("business.edit");
    const o = uuid.parse(oppId);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "business.import.badFile" };
    if (file.size > MAX_UPLOAD_BYTES) return { ok: false, error: "business.import.tooLarge" };
    const buf = Buffer.from(await file.arrayBuffer());
    const filename = path.basename(file.name).slice(0, 300);
    const kind = detectKind(filename, buf);
    if (!kind) return { ok: false, error: "business.import.badFile" };
    return await dbAsCurrentUser(async (tx, u) => {
      const [opp] = await tx`SELECT id FROM opportunities WHERE id = ${o}`;
      if (!opp) return { ok: false as const, error: "errors.forbidden" };
      const { key, hash } = await putObject(u.tenantId, buf);
      const mime = kind === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : kind === "pdf" ? "application/pdf" : "text/csv";
      const newId = randomUUID();
      await tx`INSERT INTO documents (id, tenant_id, filename, mime_type, size_bytes, sha256, storage_key, category)
               VALUES (${newId}, ${u.tenantId}, ${filename}, ${mime}, ${buf.length}, ${hash}, ${key}, 'devis_fournisseur')
               ON CONFLICT (tenant_id, sha256) DO NOTHING`;
      const [doc] = await tx`SELECT id FROM documents WHERE sha256 = ${hash}`;
      if (!doc) return { ok: false as const, error: "errors.forbidden" };
      const [dup] = await tx`SELECT 1 FROM supplier_quotes WHERE opportunity_id = ${o} AND document_id = ${doc.id}`;
      if (dup) return { ok: false as const, error: "business.import.duplicate" };
      return previewFromDoc(tx, String(doc.id), {});
    });
  } catch (e) {
    return { ok: false, error: mapError(e)?.error ?? "errors.generic" };
  }
}

const mappingSchema = z.partialRecord(z.enum(IMPORT_FIELDS), z.number().int().min(0).max(200)).transform((m) => m as Mapping);

/** Recalcule l'aperçu après correction (feuille, ligne d'en-tête, colonnes). */
export async function previewQuoteImportAction(documentId: string, opts: { sheet?: string | null; headerRow?: number; mapping?: Mapping }): Promise<PreviewResult> {
  try {
    await requireCapability("business.edit");
    const o = z.object({ sheet: z.string().max(200).nullish(), headerRow: z.number().int().min(0).max(5000).optional(), mapping: mappingSchema.optional() }).parse(opts);
    return await dbAsCurrentUser((tx) => previewFromDoc(tx, uuid.parse(documentId), o));
  } catch (e) {
    return { ok: false, error: mapError(e)?.error ?? "errors.generic" };
  }
}

const confirmSchema = z.object({
  supplier_org_id: z.uuid(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  quote_ref: z.string().trim().max(200).nullish().transform((v) => v || null),
  quote_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().or(z.literal("")).transform((v) => v || null),
  rfq_id: z.uuid().nullish().or(z.literal("")).transform((v) => v || null),
  sheet: z.string().max(200).nullish(),
  headerRow: z.number().int().min(0).max(5000),
  mapping: mappingSchema,
});

/** Étape 2 : création du devis et de ses lignes (provenance + confiance conservées). */
export async function confirmQuoteImportAction(oppId: string, documentId: string, input: z.input<typeof confirmSchema>): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const o = uuid.parse(oppId);
    const d = confirmSchema.parse(input);
    const quoteId = randomUUID();
    const res = await dbAsCurrentUser(async (tx, u) => {
      const p = await previewFromDoc(tx, uuid.parse(documentId), { sheet: d.sheet, headerRow: d.headerRow, mapping: d.mapping });
      if (!p.ok) return p.error;
      let lines = p.preview.lines;
      if (p.preview.kind !== "pdf") {
        // L'aperçu est tronqué : on relit l'intégralité pour l'import.
        const buf = await getObject(String((await tx`SELECT storage_key FROM documents WHERE id = ${documentId}`)[0]!.storage_key));
        const sheet = (await readSpreadsheet(p.preview.kind, buf)).find((s) => s.name === p.preview.sheet);
        lines = sheet ? parseRows(sheet.rows, d.headerRow, d.mapping, { sheet: p.preview.kind === "xlsx" ? sheet.name : null, file: p.preview.filename }) : [];
        if (lines.length === 0) return "business.import.noLines";
      }
      await tx`INSERT INTO supplier_quotes ${tx({
        id: quoteId, tenant_id: u.tenantId, opportunity_id: o, supplier_org_id: d.supplier_org_id, rfq_id: d.rfq_id,
        quote_ref: d.quote_ref, quote_date: d.quote_date, currency: d.currency, document_id: documentId,
      })}`;
      for (const l of lines) {
        await tx`INSERT INTO quote_lines ${tx({
          tenant_id: u.tenantId, quote_id: quoteId, line_no: l.line_no, reference: l.reference, designation: l.designation,
          quantity: l.quantity, unit: l.unit, unit_price: l.unit_price, discount_pct: l.discount_pct, tax_pct: l.tax_pct,
          is_option: l.is_option, is_accessory: l.is_accessory, provenance: JSON.stringify(l.provenance), confidence: String(l.confidence),
        })}`;
      }
      return null;
    });
    if (res) return { error: res };
    revalidateBiz();
    return { ok: true, data: { id: quoteId } };
  } catch (e) {
    const r = mapError(e);
    return r?.error === "errors.duplicate" ? { error: "business.import.duplicate" } : r;
  }
}

/* ---------------------------------------------------------------- Rapprochement */

export async function autoMatchAction(oppId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const o = uuid.parse(oppId);
    const n = await dbAsCurrentUser(async (tx, u) => {
      const data = await loadComparisonData(tx, o);
      const proposals = proposeMatches(data.reqs, data.lines, data.matches);
      for (const m of proposals) {
        await tx`INSERT INTO comparison_matches ${tx({
          tenant_id: u.tenantId, requirement_id: m.requirement_id, quote_line_id: m.quote_line_id, method: m.method, score: m.score === null ? null : String(m.score),
          validated: m.validated, validated_by: m.validated ? u.userId : null, validated_at: m.validated ? new Date() : null,
        })} ON CONFLICT (quote_line_id) DO NOTHING`;
      }
      return proposals.length;
    });
    revalidateBiz();
    return { ok: true, data: { count: String(n) } };
  } catch (e) {
    return mapError(e);
  }
}

/** Valide, rejette ou affecte manuellement une ligne de devis à un besoin. */
export async function setMatchAction(quoteLineId: string, op: "validate" | "reject" | "assign", requirementId?: string | null): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const l = uuid.parse(quoteLineId);
    await dbAsCurrentUser(async (tx, u) => {
      switch (z.enum(["validate", "reject", "assign"]).parse(op)) {
        case "validate": {
          const r = await tx`UPDATE comparison_matches SET validated = true, validated_by = ${u.userId}, validated_at = now() WHERE quote_line_id = ${l}`;
          if (r.count === 0) throw Object.assign(new Error("forbidden"), { code: "42501" });
          return;
        }
        case "reject":
          await tx`DELETE FROM comparison_matches WHERE quote_line_id = ${l}`;
          return;
        case "assign": {
          const req = uuid.parse(requirementId);
          // Le besoin et la ligne doivent appartenir à la même opportunité
          const [ok] = await tx`SELECT 1 FROM quote_lines ql JOIN supplier_quotes q ON q.id = ql.quote_id JOIN requirements r ON r.opportunity_id = q.opportunity_id
            WHERE ql.id = ${l} AND r.id = ${req}`;
          if (!ok) throw Object.assign(new Error("forbidden"), { code: "42501" });
          await tx`INSERT INTO comparison_matches ${tx({
            tenant_id: u.tenantId, requirement_id: req, quote_line_id: l, method: "manuel", score: null, validated: true, validated_by: u.userId, validated_at: new Date(),
          })} ON CONFLICT (quote_line_id) DO UPDATE SET requirement_id = EXCLUDED.requirement_id, method = 'manuel', score = NULL,
              validated = true, validated_by = EXCLUDED.validated_by, validated_at = EXCLUDED.validated_at`;
        }
      }
    });
    revalidateBiz();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/* ---------------------------------------------------------------- Offre */

/** Nouvelle version : vide, copie de la dernière, ou générée depuis les meilleurs prix validés du comparatif. */
export async function createProposalVersionAction(oppId: string, mode: "empty" | "copy" | "best"): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const o = uuid.parse(oppId);
    const m = z.enum(["empty", "copy", "best"]).parse(mode);
    const vid = randomUUID();
    const err = await dbAsCurrentUser(async (tx, u) => {
      const [opp] = await tx`SELECT id, title, currency FROM opportunities WHERE id = ${o} FOR UPDATE`;
      if (!opp) return "errors.forbidden";
      await tx`INSERT INTO proposals (tenant_id, opportunity_id, title) VALUES (${u.tenantId}, ${o}, ${opp.title}) ON CONFLICT (opportunity_id) DO NOTHING`;
      const [prop] = await tx`SELECT id FROM proposals WHERE opportunity_id = ${o}`;
      const [last] = await tx`SELECT * FROM proposal_versions WHERE proposal_id = ${prop!.id} ORDER BY version_no DESC LIMIT 1`;
      const no = (last ? Number(last.version_no) : 0) + 1;
      const header = m === "copy" && last
        ? { currency: last.currency, mobilisation_cost: last.mobilisation_cost, personnel_cost: last.personnel_cost, other_cost: last.other_cost,
            risk_pct: last.risk_pct, validity_days: last.validity_days, notes: last.notes, client_terms: last.client_terms }
        : { currency: opp.currency };
      await tx`INSERT INTO proposal_versions ${tx({ id: vid, tenant_id: u.tenantId, proposal_id: prop!.id, version_no: no, ...header })}`;
      if (m === "copy" && last) {
        await tx`INSERT INTO proposal_lines (tenant_id, version_id, line_no, requirement_id, source_quote_line_id, designation, quantity, unit,
                   unit_purchase, purchase_currency, fx_rate, freight_pct, customs_pct, margin_pct)
                 SELECT tenant_id, ${vid}, line_no, requirement_id, source_quote_line_id, designation, quantity, unit,
                   unit_purchase, purchase_currency, fx_rate, freight_pct, customs_pct, margin_pct
                 FROM proposal_lines WHERE version_id = ${last.id}`;
      }
      if (m === "best") {
        const data = await loadComparisonData(tx, o);
        const today = await serverToday();
        const { rows } = compare(data, String(opp.currency), today);
        let n = 0;
        for (const row of rows) {
          if (!row.bestQuoteId) continue;
          const cell = row.cells[row.bestQuoteId]!.find((c) => c.validated && !c.line.is_option)!;
          const q = data.quotes.find((x) => x.id === row.bestQuoteId)!;
          const rate = findRate(data.rates, q.currency, String(opp.currency), q.quote_date ?? today);
          if (!rate) continue;
          const unitNet = lineNet(cell.line).div(D(cell.line.quantity));
          await tx`INSERT INTO proposal_lines ${tx({
            tenant_id: u.tenantId, version_id: vid, line_no: ++n, requirement_id: row.requirement.id, source_quote_line_id: cell.line.id,
            designation: row.requirement.designation, quantity: String(row.requirement.quantity), unit: row.requirement.unit,
            unit_purchase: unitNet.toDecimalPlaces(4).toString(), purchase_currency: q.currency, fx_rate: rate.rate.toDecimalPlaces(10).toString(),
            freight_pct: "0", customs_pct: "0", margin_pct: "0",
          })}`;
        }
        if (n === 0) throw Object.assign(new Error("NO_BEST"), { code: "P0NB" });
      }
      return null;
    });
    if (err) return { error: err };
    revalidateBiz();
    return { ok: true, data: { id: vid } };
  } catch (e) {
    if ((e as { code?: string })?.code === "P0NB") return { error: "business.offer.noBest" };
    return mapError(e);
  }
}

/** Validation : totaux recalculés côté serveur puis version figée (immuable en base). */
export async function validateProposalVersionAction(versionId: string): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const v = uuid.parse(versionId);
    const err = await dbAsCurrentUser(async (tx, u) => {
      const [h] = await tx`SELECT * FROM proposal_versions WHERE id = ${v} FOR UPDATE`;
      if (!h) return "errors.forbidden";
      if (h.status === "validee") return "business.offer.immutable";
      const lines = await tx<CostLine[]>`SELECT quantity, unit_purchase, fx_rate, freight_pct, customs_pct, margin_pct FROM proposal_lines WHERE version_id = ${v}`;
      if (lines.length === 0) return "business.offer.noLines";
      const t = proposalTotals(h as never, lines);
      await tx`UPDATE proposal_versions SET status = 'validee', total_cost = ${t.totalCost.toString()}, total_price = ${t.totalPrice.toString()},
               validated_by = ${u.userId}, validated_at = now() WHERE id = ${v} AND status = 'brouillon'`;
      return null;
    });
    if (err) return { error: err };
    revalidateBiz();
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}

/* ------------------------------------------------- Comparateur d'achats */

const QUOTE_COST_FIELDS = ["acquisition_amount", "transport_amount", "customs_amount", "options_amount", "insurance_amount", "destination_amount"] as const;

/** Achats › Comparateur : acquisition (vide = calcul depuis les lignes), transport, options retenues d'un devis fournisseur. */
export async function updateQuoteCostAction(quoteId: string, field: string, value: string | null): Promise<ActionState> {
  try {
    await requireCapability("business.edit");
    const f = z.enum(QUOTE_COST_FIELDS).parse(field);
    const id = uuid.parse(quoteId);
    let amount: string | null = null; // chaîne : colonne numeric (pas d'arrondi flottant)
    if (value !== null) {
      const s = value.replace(/[\s  ]/g, "").replace(",", ".");
      if (!/^\d+(\.\d{1,2})?$/.test(s === "" ? "0" : s)) return { error: "purchases.compare.invalid" };
      amount = s === "" ? "0" : s;
    } else if (f !== "acquisition_amount") return { error: "purchases.compare.invalid" };
    const res = await dbAsCurrentUser((tx) => tx`UPDATE supplier_quotes SET ${tx({ [f]: amount })} WHERE id = ${id}`);
    if (res.count === 0) return { error: "errors.forbidden" };
    revalidatePath("/purchases");
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}
