import "server-only";
import { z } from "zod";
import { storeDocument } from "@/lib/connectors/inbox-service";
import type { Tx } from "@/lib/db";
import { D, roundMoney } from "@/lib/domain/money";
import { PAYMENT_METHODS } from "@/lib/domain/finance";
import { CUSTOMS_STATUSES, SHIPPING_MODES } from "@/lib/domain/purchase-dossier";
import { PO_DOC_TYPES, type PoContext, type PoDocType } from "@/lib/domain/po-documents";
import { resolveFx } from "@/lib/queries/fx";
import { detectInboxKind, MAX_UPLOAD_BYTES } from "@/lib/storage";

/**
 * Pièces du dossier d'achat : dépôt sur la commande, puis application (après vérification humaine) à la table de référence.
 * Toutes les écritures passent par la RLS de l'utilisateur et les règles de la base (commande figée après approbation,
 * réception ≤ commandé, facture brouillon, paiement cohérent avec la commande, taux daté obligatoire).
 */
type U = { tenantId: string; userId: string };
const err = (code: string) => Object.assign(new Error(code), { code });

/** Types de fichiers acceptés : PDF, images, Excel, Word, CSV, texte (signature vérifiée). */
export const PO_DOC_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.docx,.csv,.txt";

export async function addPoDocument(tx: Tx, u: U, poId: string, buf: Buffer, filename: string, docType: PoDocType): Promise<{ id: string; duplicate: boolean }> {
  if (buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) throw err("PODOC_SIZE");
  const kind = detectInboxKind(filename, buf);
  if (!kind || kind.mime === "message/rfc822") throw err("PODOC_TYPE");
  const [po] = await tx`SELECT id FROM purchase_orders WHERE id = ${poId}`;
  if (!po) throw err("42501");
  const documentId = await storeDocument(tx, u.tenantId, buf, filename, kind.mime, "achat");
  const [row] = await tx`INSERT INTO po_documents (tenant_id, po_id, document_id, doc_type) VALUES (${u.tenantId}, ${poId}, ${documentId}, ${docType})
    ON CONFLICT (po_id, document_id) DO NOTHING RETURNING id`;
  if (row) return { id: String(row.id), duplicate: false };
  const [dup] = await tx`SELECT id FROM po_documents WHERE po_id = ${poId} AND document_id = ${documentId}`;
  if (!dup) throw err("42501");
  return { id: String(dup.id), duplicate: true };
}

/** Contexte de la commande pour la lecture et les propositions (lignes, total TTC, déjà payé si visible). */
export async function loadPoContext(tx: Tx, poId: string): Promise<(PoContext & { supplier: string; status: string; projectCurrency: string }) | null> {
  const [po] = await tx`SELECT po.reference, po.currency, po.status, po.supplier_ref, o.name AS supplier, p.currency AS project_currency
    FROM purchase_orders po JOIN organizations o ON o.id = po.supplier_org_id JOIN projects p ON p.id = po.project_id WHERE po.id = ${poId}`;
  if (!po) return null;
  const lines = await tx`SELECT id, line_no, reference, designation, quantity::text AS quantity, unit_price::text AS unit_price, tax_pct::text AS tax_pct,
    received_qty::text AS received_qty FROM po_lines WHERE po_id = ${poId} ORDER BY line_no`;
  const [paid] = await tx`SELECT coalesce(sum(amount), 0)::text AS paid FROM payments WHERE po_id = ${poId}`;
  const total = lines.reduce((a, l) => a.plus(D(String(l.quantity)).mul(String(l.unit_price)).mul(D(100).plus(String(l.tax_pct))).div(100)), D(0));
  return {
    reference: String(po.reference), currency: String(po.currency), status: String(po.status), supplierRef: (po.supplier_ref as string | null) ?? null,
    supplier: String(po.supplier), projectCurrency: String(po.project_currency), totalTtc: total.toFixed(2), paid: String(paid?.paid ?? "0"),
    lines: lines.map((l) => ({ id: String(l.id), line_no: Number(l.line_no), reference: (l.reference as string | null) ?? null, designation: String(l.designation),
      quantity: String(l.quantity), unit_price: String(l.unit_price), tax_pct: String(l.tax_pct), received_qty: String(l.received_qty) })),
  };
}

/* ------------------------------------------------------------------ Application (après vérification) */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optDay = day.nullish().or(z.literal("")).transform((v) => v || null);
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const dec = (opts: { pos?: boolean } = {}) => z.string().trim().transform((v) => v.replace(/[\s\u00a0]/g, "").replace(",", "."))
  .pipe(z.string().regex(/^\d+(\.\d{1,4})?$/)).refine((v) => !opts.pos || Number(v) > 0);
const optDec = z.string().trim().nullish().transform((v) => (v ? v.replace(/[\s\u00a0]/g, "").replace(",", ".") : null))
  .pipe(z.string().regex(/^\d+(\.\d{1,3})?$/).nullable());
const pct = dec().refine((v) => Number(v) <= 100);
const uuidOrEmpty = z.uuid().nullish().or(z.literal("")).transform((v) => v || null);

export const applySchemas = {
  order: z.object({
    supplier_ref: optText(100), ordered_on: optDay, replace_lines: z.boolean().default(false),
    lines: z.array(z.object({ reference: optText(100), designation: z.string().trim().min(1).max(1000), quantity: dec({ pos: true }), unit: optText(30),
      unit_price: dec(), tax_pct: pct })).max(500).default([]),
  }),
  invoice: z.object({
    number: z.string().trim().min(1).max(100), issue_date: day, due_date: optDay,
    lines: z.array(z.object({ po_line_id: uuidOrEmpty, reference: optText(100), description: z.string().trim().min(1).max(1000), quantity: dec({ pos: true }),
      unit_price: dec(), discount_pct: pct, tax_pct: pct })).min(1).max(500),
  }),
  payment: z.object({
    amount: dec({ pos: true }).refine((v) => /^\d+(\.\d{1,2})?$/.test(v)), paid_on: day,
    method: z.enum(PAYMENT_METHODS).nullish().or(z.literal("")).transform((v) => v || null), reference: optText(200),
  }),
  shipping: z.object({
    shipping_mode: z.enum(SHIPPING_MODES).nullish().or(z.literal("")).transform((v) => v || null),
    forwarder: optText(200), tracking_ref: optText(100), shipped_on: optDay, eta: optDay,
    customs_status: z.enum(CUSTOMS_STATUSES).nullish().or(z.literal("")).transform((v) => v || null), arrived_on: optDay,
    package_count: z.string().trim().nullish().transform((v) => (v ? v : null)).pipe(z.string().regex(/^\d{1,6}$/).nullable()),
    gross_weight_kg: optDec, chargeable_weight_kg: optDec, volume_m3: optDec,
    packing_list: z.array(z.object({ numero: optText(50), dimensions_cm: optText(100), poids_kg: optDec, contenu: optText(300) })).max(500).default([]),
  }),
  receipts: z.object({
    received_on: day, delivery_ref: optText(100),
    lines: z.array(z.object({ po_line_id: z.uuid(), quantity: z.string().trim().transform((v) => v.replace(",", ".")).pipe(z.string().regex(/^\d+(\.\d{1,4})?$/).or(z.literal(""))) })).max(500),
  }),
  none: z.object({}),
} as const;

export type ApplyKind = keyof typeof applySchemas;
/** Traitement attendu selon le type de pièce. */
export const APPLY_KIND: Record<PoDocType, ApplyKind> = {
  devis: "order", bon_commande: "order", facture: "invoice", preuve_paiement: "payment",
  transport: "shipping", colisage: "shipping", bon_livraison: "receipts", autre: "none",
};
export const APPLY_CAPABILITY: Record<ApplyKind, "purchases.edit" | "finance.edit"> = {
  order: "purchases.edit", invoice: "finance.edit", payment: "finance.edit", shipping: "purchases.edit", receipts: "purchases.edit", none: "purchases.edit",
};

export type ApplyResult = { appliedKind: string | null; appliedId: string | null; href: string | null };

/**
 * Applique une pièce vérifiée : une seule fois (verrou + statut), dans une seule transaction avec l'écriture métier.
 * Le contenu (payload) est celui que l'utilisateur a relu et corrigé, jamais la lecture brute.
 */
export async function applyPoDocument(tx: Tx, u: U, id: string, payload: unknown): Promise<ApplyResult> {
  const [d] = await tx`SELECT pd.id, pd.po_id, pd.doc_type, pd.status, pd.document_id, po.status AS po_status, po.project_id, po.supplier_org_id, po.currency,
      po.reference, po.ordered_on, p.legal_entity_id, p.currency AS project_currency
    FROM po_documents pd JOIN purchase_orders po ON po.id = pd.po_id JOIN projects p ON p.id = po.project_id WHERE pd.id = ${id} FOR UPDATE OF pd`;
  if (!d) throw err("42501");
  if (d.status !== "a_verifier") throw err("PODOC_DONE");
  const kind = APPLY_KIND[d.doc_type as PoDocType];
  const poId = String(d.po_id);
  let out: ApplyResult = { appliedKind: null, appliedId: null, href: null };

  switch (kind) {
    case "order": {
      const v = applySchemas.order.parse(payload);
      if (v.replace_lines) {
        if (d.po_status !== "demande") throw err("PODOC_LOCKED");
        if (v.lines.length === 0) throw err("23514");
        await tx`DELETE FROM po_lines WHERE po_id = ${poId}`;
        let n = 1;
        for (const l of v.lines) {
          await tx`INSERT INTO po_lines ${tx({ tenant_id: u.tenantId, po_id: poId, line_no: n++, reference: l.reference, designation: l.designation,
            quantity: l.quantity, unit: l.unit, unit_price: l.unit_price, tax_pct: l.tax_pct })}`;
        }
      }
      await tx`UPDATE purchase_orders SET supplier_ref = coalesce(${v.supplier_ref}, supplier_ref),
        ordered_on = CASE WHEN status <> 'demande' AND ordered_on IS NULL THEN ${v.ordered_on}::date ELSE ordered_on END WHERE id = ${poId}`;
      out = { appliedKind: v.replace_lines ? "po_lines" : "po_header", appliedId: poId, href: "#commande-lignes" };
      break;
    }
    case "invoice": {
      const v = applySchemas.invoice.parse(payload);
      const poLines = new Set((await tx`SELECT id FROM po_lines WHERE po_id = ${poId}`).map((r) => String(r.id)));
      if (v.lines.some((l) => l.po_line_id && !poLines.has(l.po_line_id))) throw err("42501");
      const fx = await resolveFx(tx, String(d.currency), String(d.project_currency), v.issue_date);
      const [inv] = await tx`INSERT INTO invoices ${tx({
        tenant_id: u.tenantId, project_id: d.project_id, direction: "fournisseur", kind: "facture", org_id: d.supplier_org_id, po_id: poId,
        number: v.number, issue_date: v.issue_date, due_date: v.due_date, currency: d.currency, amount_ht: "0", tax_amount: "0", status: "brouillon",
        document_id: d.document_id, notes: `Créée depuis la pièce du dossier d'achat ${String(d.reference)}`, ...fx,
      })} RETURNING id`;
      let pos = 0;
      for (const l of v.lines) {
        await tx`INSERT INTO invoice_lines ${tx({ tenant_id: u.tenantId, invoice_id: inv!.id, position: pos++, description: l.description, reference: l.reference,
          quantity: l.quantity, unit_price: l.unit_price, discount_pct: l.discount_pct, tax_pct: l.tax_pct, po_line_id: l.po_line_id })}`;
      }
      out = { appliedKind: "invoice", appliedId: String(inv!.id), href: `/finance/invoices/${inv!.id}` };
      break;
    }
    case "payment": {
      const v = applySchemas.payment.parse(payload);
      const [p] = await tx`INSERT INTO payments ${tx({
        tenant_id: u.tenantId, legal_entity_id: d.legal_entity_id, direction: "decaissement", org_id: d.supplier_org_id, paid_on: v.paid_on, currency: d.currency,
        amount: roundMoney(v.amount, String(d.currency)).toString(), method: v.method, reference: v.reference ?? String(d.reference), po_id: poId, document_id: d.document_id,
      })} RETURNING id`;
      out = { appliedKind: "payment", appliedId: String(p!.id), href: "#etape-payer" };
      break;
    }
    case "shipping": {
      if (d.po_status === "demande" || d.po_status === "annulee") throw err("PODOC_NOT_SENT");
      const v = applySchemas.shipping.parse(payload);
      const { packing_list, ...cols } = v;
      await tx`UPDATE purchase_orders SET ${tx({ ...cols, packing_list: packing_list.length ? tx.json(packing_list as never) : null } as never)} WHERE id = ${poId}`;
      out = { appliedKind: "shipping", appliedId: poId, href: "#etape-acheminer" };
      break;
    }
    case "receipts": {
      const v = applySchemas.receipts.parse(payload);
      const rows = v.lines.filter((l) => l.quantity && D(l.quantity).gt(0));
      if (rows.length === 0) throw err("23514");
      const poLines = new Set((await tx`SELECT id FROM po_lines WHERE po_id = ${poId}`).map((r) => String(r.id)));
      if (rows.some((l) => !poLines.has(l.po_line_id))) throw err("42501");
      for (const l of rows) {
        await tx`INSERT INTO receipts ${tx({ tenant_id: u.tenantId, po_line_id: l.po_line_id, received_on: v.received_on, quantity: l.quantity,
          notes: v.delivery_ref ? `Bon de livraison ${v.delivery_ref}` : "Bon de livraison (pièce du dossier)" })}`;
      }
      out = { appliedKind: "receipts", appliedId: null, href: "#etape-receptionner" };
      break;
    }
    case "none":
      break;
  }
  await tx`UPDATE po_documents SET status = 'applique', applied_kind = ${out.appliedKind}, applied_id = ${out.appliedId} WHERE id = ${id}`;
  return out;
}

export const isPoDocType = (v: unknown): v is PoDocType => typeof v === "string" && (PO_DOC_TYPES as readonly string[]).includes(v);
