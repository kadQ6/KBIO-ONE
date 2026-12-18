"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ActionError, useRun } from "@/components/actions/use-run";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/field";
import { applyPoDocumentAction, extractPoDocumentAction, setPoDocumentIgnoredAction, setPoDocumentTypeAction, uploadPoDocumentAction } from "@/lib/actions/po-documents";
import type { ActionState } from "@/lib/actions/result";
import { PAYMENT_METHODS } from "@/lib/domain/finance";
import { CUSTOMS_STATUSES, SHIPPING_MODES } from "@/lib/domain/purchase-dossier";
import type { DocCheck, InvoiceProposal, OrderProposal, PaymentProposal, PoDocType, ReceiptProposal, ShippingProposal } from "@/lib/domain/po-documents";

type Opt = { value: string; label: string };
export type DocProposal =
  | { kind: "order"; value: OrderProposal; canReplace: boolean; diffs: { line: string; doc: string; qty: boolean; price: boolean }[] }
  | { kind: "invoice"; value: InvoiceProposal }
  | { kind: "payment"; value: PaymentProposal }
  | { kind: "shipping"; value: ShippingProposal }
  | { kind: "receipts"; value: ReceiptProposal & { delivery_ref: string } }
  | { kind: "none" };
export type PoDocRow = {
  id: string; type: PoDocType; status: "a_verifier" | "applique" | "ignore"; filename: string; documentId: string; createdAt: string;
  read: boolean; readType: PoDocType | null; appliedKind: string | null; appliedHref: string | null; canApply: boolean;
  proposal: DocProposal; checks: DocCheck[];
};

const lbl = "block space-y-1 text-xs";
const cap = "font-medium text-muted";

/** Dépôt d'une ou plusieurs pièces d'un même type ; lecture lancée aussitôt si l'IA est disponible. */
export function PoDocUpload({ poId, types, accept, ai }: { poId: string; types: PoDocType[]; accept: string; ai: boolean }) {
  const t = useTranslations("poDocs");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [state, setState] = useState<ActionState>();
  const [msg, setMsg] = useState("");
  const ref = useRef<HTMLFormElement>(null);
  return (
    <form ref={ref} className="grid gap-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end" onSubmit={(e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const files = fd.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
      if (!files.length) { setState({ error: "poDocs.err.noFile" }); return; }
      start(async () => {
        setState(undefined);
        const ids: string[] = [];
        for (const f of files) {
          const one = new FormData(); one.set("doc_type", String(fd.get("doc_type"))); one.set("file", f);
          setMsg(t("uploading", { name: f.name }));
          const r = await uploadPoDocumentAction(poId, one);
          if (!r?.ok) { setState(r); setMsg(""); router.refresh(); return; }
          if (r.data?.duplicate !== "true") ids.push(String(r.data?.id));
        }
        router.refresh();
        if (ai) for (const id of ids) {
          setMsg(t("reading"));
          const r = await extractPoDocumentAction(id);
          if (!r?.ok) setState(r);
          router.refresh();
        }
        setMsg("");
        ref.current?.reset();
      });
    }}>
      <label className={lbl}><span className={cap}>{t("type")}</span>
        <Select name="doc_type" defaultValue={types[0]} disabled={pending}>
          {types.map((x) => <option key={x} value={x}>{t(`types.${x}`)}</option>)}
        </Select></label>
      <label className={lbl}><span className={cap}>{t("file")}</span>
        <Input type="file" name="file" multiple accept={accept} disabled={pending} className="h-auto py-1.5" /></label>
      <span className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>{pending ? msg || t("uploadingShort") : t("upload")}</Button>
      </span>
      <span className="sm:col-span-3"><ActionError state={state} /></span>
    </form>
  );
}

/** Une pièce : statut, lecture, vérification et application. */
export function PoDocItem({ doc, ai, types, lineOpts, currency, today, canEdit }: {
  doc: PoDocRow; ai: boolean; types: PoDocType[]; lineOpts: Opt[]; currency: string; today: string; canEdit: boolean;
}) {
  const t = useTranslations("poDocs");
  const { pending, state, run } = useRun();
  const [open, setOpen] = useState(false);
  const tone = doc.status === "applique" ? "ok" : doc.status === "ignore" ? "neutral" : "warn";
  return (
    <li className="py-2" data-podoc={doc.type}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge tone="info">{t(`types.${doc.type}`)}</Badge>
          <a href={`/documents/${doc.documentId}`} className="truncate text-sm text-accent hover:underline">{doc.filename}</a>
          <span className="text-xs text-muted">{doc.createdAt}</span>
          <Badge tone={tone}>{t(`status.${doc.status}`)}</Badge>
          {doc.status === "applique" && doc.appliedHref ? <a href={doc.appliedHref} className="text-xs text-accent hover:underline">{t(`applied.${doc.appliedKind ?? "none"}`)} ›</a> : null}
        </span>
        {doc.status === "a_verifier" && canEdit && (
          <span className="flex flex-wrap items-center gap-1">
            {ai && <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => extractPoDocumentAction(doc.id))}>
              {pending ? t("reading") : doc.read ? t("reread") : t("read")}</Button>}
            {doc.canApply && <Button size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? t("close") : t("review")}</Button>}
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setPoDocumentIgnoredAction(doc.id, true))}>{t("ignore")}</Button>
          </span>
        )}
        {doc.status === "ignore" && canEdit && <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setPoDocumentIgnoredAction(doc.id, false))}>{t("restore")}</Button>}
      </div>
      <ActionError state={state} />
      {doc.status === "a_verifier" && doc.readType && doc.readType !== doc.type && canEdit && (
        <p className="mt-1 text-xs text-warn">{t("typeMismatch", { read: t(`types.${doc.readType}`) })}{" "}
          <button type="button" className="underline" disabled={pending} onClick={() => run(() => setPoDocumentTypeAction(doc.id, doc.readType!))}>{t("useReadType")}</button></p>
      )}
      {doc.status === "a_verifier" && !doc.read && <p className="mt-1 text-xs text-muted">{ai ? t("notRead") : t("noAi")}</p>}
      {open && doc.status === "a_verifier" && (
        <div className="mt-2 rounded-lg border border-border p-3">
          {doc.read && <Checks checks={doc.checks} />}
          <Review key={`${doc.read}-${doc.type}`} doc={doc} lineOpts={lineOpts} currency={currency} today={today} types={types} />
        </div>
      )}
    </li>
  );
}

function Checks({ checks }: { checks: DocCheck[] }) {
  const t = useTranslations("poDocs.checks");
  return (
    <ul className="mb-3 space-y-1 text-xs">
      {checks.map((c, i) => (
        <li key={i} className={c.tone === "danger" ? "text-danger" : c.tone === "warn" ? "text-warn" : "text-ok"}>
          {c.tone === "ok" ? "✓" : "⚠"} {t(c.key, c.values ?? {})}</li>
      ))}
    </ul>
  );
}

function Review({ doc, lineOpts, currency, today }: { doc: PoDocRow; lineOpts: Opt[]; currency: string; today: string; types: PoDocType[] }) {
  const t = useTranslations("poDocs");
  const tr = useTranslations();
  const { pending, state, run } = useRun();
  const p = doc.proposal;
  const [v, setV] = useState<Record<string, unknown>>(p.kind === "none" ? {} : { ...(p.value as object), ...(p.kind === "order" ? { replace_lines: false } : {}) });
  const set = (k: string) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const lines = (v.lines as Record<string, string>[] | undefined) ?? [];
  const setLine = (i: number, k: string, val: string) => setV({ ...v, lines: lines.map((l, j) => (j === i ? { ...l, [k]: val } : l)) });
  const text = (k: string, label: string, o: { type?: string; max?: string; req?: boolean } = {}) => (
    <label className={lbl}><span className={cap}>{label}{o.req ? " *" : ""}</span>
      <Input type={o.type ?? "text"} required={o.req} max={o.max} value={String(v[k] ?? "")} onChange={set(k)} /></label>
  );
  const submit = () => run(() => applyPoDocumentAction(doc.id, v));

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="space-y-3">
      {p.kind === "order" && (
        <>
          <div className="grid gap-2 sm:grid-cols-3">{text("supplier_ref", t("f.supplierRef"))}{text("ordered_on", t("f.orderedOn"), { type: "date", max: today })}</div>
          {p.diffs.length > 0 && <div className="text-xs"><p className="font-medium">{t("diffsTitle")}</p>
            <ul className="list-disc pl-4">{p.diffs.map((d, i) => <li key={i}>{d.line} ↔ {d.doc} : {[d.qty && t("diffQty"), d.price && t("diffPrice")].filter(Boolean).join(", ")}</li>)}</ul></div>}
          {p.canReplace && lines.length > 0 && (
            <>
              <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={!!v.replace_lines} onChange={(e) => setV({ ...v, replace_lines: e.target.checked })} />
                {t("replaceLines", { n: lines.length })}</label>
              {!!v.replace_lines && <LinesTable lines={lines} setLine={setLine} cols={["reference", "designation", "quantity", "unit_price", "tax_pct"]} />}
            </>
          )}
          {!p.canReplace && <p className="text-xs text-muted">{t("linesLocked")}</p>}
        </>
      )}
      {p.kind === "invoice" && (
        <>
          <div className="grid gap-2 sm:grid-cols-3">{text("number", t("f.invoiceNumber"), { req: true })}{text("issue_date", t("f.issueDate"), { type: "date", req: true })}{text("due_date", t("f.dueDate"), { type: "date" })}</div>
          <LinesTable lines={lines} setLine={setLine} cols={["po_line_id", "reference", "description", "quantity", "unit_price", "discount_pct", "tax_pct"]} lineOpts={lineOpts} />
          <InvoiceTotals lines={lines} read={p.value} currency={currency} />
          <p className="text-xs text-muted">{t("invoiceDraft")}</p>
        </>
      )}
      {p.kind === "payment" && (
        <div className="grid gap-2 sm:grid-cols-4">
          {text("amount", t("f.amount", { currency }), { req: true })}{text("paid_on", t("f.paidOn"), { type: "date", req: true, max: today })}
          <label className={lbl}><span className={cap}>{t("f.method")}</span>
            <Select value={String(v.method ?? "")} onChange={set("method")}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{tr(`enums.paymentMethod.${m}`)}</option>)}</Select></label>
          {text("reference", t("f.reference"))}
        </div>
      )}
      {p.kind === "shipping" && (
        <>
          <div className="grid gap-2 sm:grid-cols-4">
            <label className={lbl}><span className={cap}>{t("f.mode")}</span>
              <Select value={String(v.shipping_mode ?? "")} onChange={set("shipping_mode")}><option value="">—</option>{SHIPPING_MODES.map((m) => <option key={m} value={m}>{tr(`dossier.ship.modes.${m}`)}</option>)}</Select></label>
            {text("forwarder", t("f.forwarder"))}{text("tracking_ref", t("f.tracking"))}
            <label className={lbl}><span className={cap}>{t("f.customs")}</span>
              <Select value={String(v.customs_status ?? "")} onChange={set("customs_status")}><option value="">—</option>{CUSTOMS_STATUSES.map((m) => <option key={m} value={m}>{tr(`dossier.ship.customsStatus.${m}`)}</option>)}</Select></label>
            {text("shipped_on", t("f.shippedOn"), { type: "date" })}{text("eta", t("f.eta"), { type: "date" })}{text("arrived_on", t("f.arrivedOn"), { type: "date", max: today })}
          </div>
          <div className="grid gap-2 sm:grid-cols-4">{text("package_count", t("f.packages"))}{text("gross_weight_kg", t("f.grossKg"))}{text("chargeable_weight_kg", t("f.chargeableKg"))}{text("volume_m3", t("f.volume"))}</div>
          {Array.isArray(v.packing_list) && (v.packing_list as unknown[]).length > 0 && (
            <PackingTable rows={v.packing_list as Record<string, string>[]} onChange={(rows) => setV({ ...v, packing_list: rows })} />
          )}
        </>
      )}
      {p.kind === "receipts" && (
        <>
          <div className="grid gap-2 sm:grid-cols-3">{text("received_on", t("f.receivedOn"), { type: "date", req: true, max: today })}{text("delivery_ref", t("f.deliveryRef"))}</div>
          {lines.length === 0 ? <p className="text-xs text-muted">{t("nothingToReceive")}</p> : (
            <table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted"><th className="py-1">{t("f.line")}</th><th className="py-1 text-right">{t("f.rest")}</th><th className="py-1 text-right">{t("f.qtyDelivered")}</th></tr></thead>
              <tbody className="divide-y divide-border">{lines.map((l, i) => (
                <tr key={l.po_line_id}><td className="py-1">{lineOpts.find((o) => o.value === l.po_line_id)?.label}</td><td className="py-1 text-right tabular-nums">{l.max}</td>
                  <td className="py-1 text-right"><Input aria-label={t("f.qtyDelivered")} className="ml-auto h-8 w-24 text-right" inputMode="decimal" value={l.quantity ?? ""} onChange={(e) => setLine(i, "quantity", e.target.value)} /></td></tr>
              ))}</tbody></table>
          )}
        </>
      )}
      {p.kind === "none" && <p className="text-xs text-muted">{t("noneHelp")}</p>}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
        <Button type="submit" size="sm" disabled={pending}>{t(`apply.${p.kind}`)}</Button>
        <span className="text-xs text-muted">{t("applyHint")}</span>
        <ActionError state={state} />
      </div>
    </form>
  );
}

function LinesTable({ lines, setLine, cols, lineOpts }: { lines: Record<string, string>[]; setLine: (i: number, k: string, v: string) => void; cols: string[]; lineOpts?: Opt[] }) {
  const t = useTranslations("poDocs.f");
  const num = new Set(["quantity", "unit_price", "discount_pct", "tax_pct"]);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[40rem] text-xs">
        <thead><tr className="text-left text-muted">{cols.map((c) => <th key={c} className="py-1 pr-1">{t(`col.${c}`)}</th>)}</tr></thead>
        <tbody className="divide-y divide-border">
          {lines.map((l, i) => (
            <tr key={i}>{cols.map((c) => (
              <td key={c} className="py-1 pr-1">
                {c === "po_line_id" && lineOpts ? (
                  <Select aria-label={t(`col.${c}`)} className={`h-8 w-40 text-xs ${l.po_line_id ? "" : "border-warn"}`} value={l.po_line_id ?? ""} onChange={(e) => setLine(i, c, e.target.value)}>
                    <option value="">{t("outOfOrder")}</option>{lineOpts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                ) : (
                  <Input aria-label={t(`col.${c}`)} className={`h-8 text-xs ${num.has(c) ? "w-24 text-right" : c === "reference" ? "w-28" : "min-w-48"}`}
                    inputMode={num.has(c) ? "decimal" : undefined} value={l[c] ?? ""} onChange={(e) => setLine(i, c, e.target.value)} />
                )}
              </td>
            ))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PackingTable({ rows, onChange }: { rows: Record<string, string>[]; onChange: (r: Record<string, string>[]) => void }) {
  const t = useTranslations("poDocs.f");
  const cols = ["numero", "dimensions_cm", "poids_kg", "contenu"];
  return (
    <div className="overflow-x-auto"><p className="mb-1 text-xs font-medium">{t("packingList", { n: rows.length })}</p>
      <table className="w-full min-w-[32rem] text-xs"><thead><tr className="text-left text-muted">{cols.map((c) => <th key={c} className="py-1 pr-1">{t(`col.${c}`)}</th>)}</tr></thead>
        <tbody className="divide-y divide-border">{rows.map((r, i) => (
          <tr key={i}>{cols.map((c) => <td key={c} className="py-1 pr-1"><Input aria-label={t(`col.${c}`)} className="h-8 text-xs" value={r[c] ?? ""}
            onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, [c]: e.target.value } : x)))} /></td>)}</tr>
        ))}</tbody></table></div>
  );
}

/** Total recalculé ligne à ligne (même arrondi que la base) comparé au total lu sur la facture. */
function InvoiceTotals({ lines, read, currency }: { lines: Record<string, string>[]; read: InvoiceProposal; currency: string }) {
  const t = useTranslations("poDocs");
  const n = (s: string | undefined) => Number(String(s ?? "").replace(",", ".")) || 0;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  let ht = 0, tva = 0;
  for (const l of lines) { const h = r2(n(l.quantity) * n(l.unit_price) * (1 - n(l.discount_pct) / 100)); ht += h; tva += r2(h * n(l.tax_pct) / 100); }
  const f = (x: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency }).format(x);
  const gap = read.read_ht !== null && Math.abs(r2(ht) - Number(read.read_ht)) > 0.01;
  return (
    <p className={`text-xs ${gap ? "text-danger" : "text-muted"}`}>
      {t("totals", { ht: f(r2(ht)), tva: f(r2(tva)) })}
      {read.read_ht !== null ? ` · ${t("totalsRead", { ht: f(Number(read.read_ht)) })}` : ""}{gap ? ` — ${t("totalsGap")}` : ""}
    </p>
  );
}
