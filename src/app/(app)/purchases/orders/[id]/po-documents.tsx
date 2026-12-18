import { getFormatter, getTranslations } from "next-intl/server";
import { Card } from "@/components/ui/feedback";
import type { Tx } from "@/lib/db";
import {
  docChecks, emptyExtraction, FINANCE_DOC_TYPES, invoiceFromOrder, invoiceProposal, matchLines, orderProposal, paymentProposal, PO_DOC_TYPES,
  poDocExtractionSchema, receiptProposal, shippingProposal, type PoDocType, type ShippingProposal,
} from "@/lib/domain/po-documents";
import { APPLY_KIND, loadPoContext, PO_DOC_ACCEPT } from "@/lib/purchases/po-documents";
import { isoDay } from "@/lib/utils";
import { PoDocItem, PoDocUpload, type DocProposal, type PoDocRow } from "./po-documents-client";

type R = Record<string, unknown>;

/** Charge les pièces visibles (RLS) et prépare, pour chacune, la proposition pré-remplie et les contrôles. */
export async function loadPoDocuments(tx: Tx, poId: string, po: R, caps: { finance: boolean; financeEdit: boolean; edit: boolean }): Promise<PoDocRow[]> {
  const rows = await tx`SELECT pd.id, pd.doc_type, pd.status, pd.extraction, pd.applied_kind, pd.applied_id, pd.created_at, d.id AS document_id, d.filename
    FROM po_documents pd JOIN documents d ON d.id = pd.document_id WHERE pd.po_id = ${poId} ORDER BY pd.created_at DESC LIMIT 200`;
  if (rows.length === 0) return [];
  const ctx = await loadPoContext(tx, poId);
  if (!ctx) return [];
  const current: ShippingProposal = {
    shipping_mode: String(po.shipping_mode ?? ""), forwarder: String(po.forwarder ?? ""), tracking_ref: String(po.tracking_ref ?? ""),
    shipped_on: po.shipped_on ? isoDay(po.shipped_on) : "", eta: po.eta ? isoDay(po.eta) : "", customs_status: String(po.customs_status ?? ""),
    arrived_on: po.arrived_on ? isoDay(po.arrived_on) : "", package_count: po.package_count == null ? "" : String(po.package_count),
    gross_weight_kg: po.gross_weight_kg == null ? "" : String(po.gross_weight_kg), chargeable_weight_kg: po.chargeable_weight_kg == null ? "" : String(po.chargeable_weight_kg),
    volume_m3: po.volume_m3 == null ? "" : String(po.volume_m3), packing_list: Array.isArray(po.packing_list) ? (po.packing_list as ShippingProposal["packing_list"]) : [],
  };
  return rows.map((r) => {
    const type = String(r.doc_type) as PoDocType;
    const parsed = r.extraction ? poDocExtractionSchema.safeParse(r.extraction) : null;
    const read = !!parsed?.success;
    const ex = parsed?.success ? parsed.data : emptyExtraction(type);
    const matches = matchLines(ctx.lines, ex.lignes);
    const kind = APPLY_KIND[type];
    let proposal: DocProposal;
    switch (kind) {
      case "order": {
        const label = (id: string | null) => { const l = ctx.lines.find((x) => x.id === id); return l ? `${l.line_no}. ${l.designation}` : ""; };
        proposal = { kind, value: orderProposal(ex), canReplace: ctx.status === "demande",
          diffs: matches.filter((m) => m.qtyDiff || m.priceDiff).map((m) => ({ line: label(m.po_line_id), doc: m.doc.designation, qty: m.qtyDiff, price: m.priceDiff })) };
        break;
      }
      case "invoice": {
        const v = invoiceProposal(ex, matches, ctx);
        proposal = { kind, value: v.lines.length ? v : { ...v, lines: invoiceFromOrder(ctx) } };
        break;
      }
      case "payment": proposal = { kind, value: paymentProposal(ex, ctx) }; break;
      case "shipping": {
        const s = shippingProposal(ex);
        const merged = Object.fromEntries(Object.entries(current).map(([k, cur]) => {
          const got = s[k as keyof ShippingProposal];
          return [k, Array.isArray(got) ? (got.length ? got : cur) : got || cur];
        })) as ShippingProposal;
        proposal = { kind, value: merged };
        break;
      }
      case "receipts": proposal = { kind, value: { ...receiptProposal(ex, matches, ctx), delivery_ref: ex.numero ?? "" } }; break;
      default: proposal = { kind: "none" };
    }
    if (proposal.kind === "receipts" && !proposal.value.received_on) proposal.value.received_on = "";
    const needsFinanceEdit = kind === "invoice" || kind === "payment";
    return {
      id: String(r.id), type, status: r.status as PoDocRow["status"], filename: String(r.filename), documentId: String(r.document_id),
      createdAt: isoDay(r.created_at), read, readType: read && ex.type_document !== type ? ex.type_document : null,
      appliedKind: (r.applied_kind as string | null) ?? null,
      appliedHref: r.applied_kind === "invoice" ? `/finance/invoices/${r.applied_id}` : r.applied_kind === "payment" ? "#etape-payer"
        : r.applied_kind === "shipping" ? "#etape-acheminer" : r.applied_kind === "receipts" ? "#etape-receptionner" : r.applied_kind ? "#commande-lignes" : null,
      canApply: caps.edit && (!needsFinanceEdit || caps.financeEdit) && (kind !== "shipping" || !["demande", "annulee"].includes(ctx.status))
        && (kind !== "receipts" || ["envoyee", "recue_partielle"].includes(ctx.status)),
      proposal, checks: read ? docChecks(ex, ctx, matches) : [],
    } satisfies PoDocRow;
  });
}

export async function PoDocumentsCard({ poId, docs, lineOpts, currency, today, canEdit, seeFinance, ai, aiReason }: {
  poId: string; docs: PoDocRow[]; lineOpts: { value: string; label: string }[]; currency: string; today: string; canEdit: boolean; seeFinance: boolean;
  ai: boolean; aiReason: string | null;
}) {
  const t = await getTranslations("poDocs");
  const fmt = await getFormatter();
  const types = PO_DOC_TYPES.filter((x) => seeFinance || !FINANCE_DOC_TYPES.includes(x));
  const todo = docs.filter((d) => d.status === "a_verifier").length;
  return (
    <Card className="mt-4" id="pieces">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="scroll-mt-20 text-sm font-semibold">{t("title")}</h2>
        {todo > 0 && <span className="text-xs text-warn">{t("todo", { n: fmt.number(todo) })}</span>}
      </div>
      <p className="mb-3 text-xs text-muted">{t("help")}{!ai && aiReason ? ` ${t(`aiOff.${aiReason}`)}` : ""}</p>
      {canEdit && <PoDocUpload poId={poId} types={types} accept={PO_DOC_ACCEPT} ai={ai} />}
      {docs.length > 0 && (
        <ul className="mt-3 divide-y divide-border">
          {docs.map((d) => <PoDocItem key={d.id} doc={d} ai={ai} types={types} lineOpts={lineOpts} currency={currency} today={today} canEdit={canEdit} />)}
        </ul>
      )}
    </Card>
  );
}
