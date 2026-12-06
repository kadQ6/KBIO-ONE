"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type KeyboardEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { updatePoLineCellAction } from "@/lib/actions/finance";
import { cn } from "@/lib/utils";

export interface GridLine {
  id: string; poId: string; projectId: string; projectCode: string; entity: string; reference: string; status: string; supplier: string; currency: string;
  lineNo: number; designation: string; quantity: string; unit: string | null; unitPrice: string; taxPct: string; amountHt: string; receivedQty: string;
}

const EDITABLE = ["designation", "quantity", "unit", "unit_price", "tax_pct"] as const;
type Field = (typeof EDITABLE)[number];
const value = (l: GridLine, f: Field) => (f === "designation" ? l.designation : f === "quantity" ? l.quantity : f === "unit" ? l.unit ?? "" : f === "unit_price" ? l.unitPrice : l.taxPct);

/**
 * Tableau achats type tableur : lignes de commande tous projets.
 * Édition directe des demandes non approuvées : Entrée ou double-clic pour modifier, Entrée valide (et descend), Tab passe à la cellule suivante,
 * Échap annule. Les commandes approuvées sont figées (contrôle en base).
 */
export function PurchasesGrid({ lines, canEdit }: { lines: GridLine[]; canEdit: boolean }) {
  const t = useTranslations();
  const fmt = useFormatter();
  const router = useRouter();
  const [pending, start] = useTransition();
  const startTransition = start;
  const [edit, setEdit] = useState<{ row: number; field: Field; draft: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cells = useRef(new Map<string, HTMLButtonElement | null>());
  const editable = (l: GridLine) => canEdit && l.status === "demande";
  const num = (v: string, d = 2) => fmt.number(Number(v), { minimumFractionDigits: d, maximumFractionDigits: Math.max(d, 4) });
  const focusCell = (row: number, field: Field) => requestAnimationFrame(() => cells.current.get(`${row}:${field}`)?.focus());

  const nextEditable = (row: number, field: Field, dir: "right" | "down"): [number, Field] | null => {
    if (dir === "right") {
      const i = EDITABLE.indexOf(field);
      if (i < EDITABLE.length - 1) return [row, EDITABLE[i + 1]!];
      for (let r = row + 1; r < lines.length; r++) if (editable(lines[r]!)) return [r, EDITABLE[0]];
      return null;
    }
    for (let r = row + 1; r < lines.length; r++) if (editable(lines[r]!)) return [r, field];
    return null;
  };

  const commit = (move: "right" | "down" | null) => {
    if (!edit) return;
    const l = lines[edit.row]!;
    const cur = edit;
    const go = () => { setEdit(null); const n = move ? nextEditable(cur.row, cur.field, move) : null; if (n) focusCell(n[0], n[1]); else focusCell(cur.row, cur.field); };
    if (cur.draft === value(l, cur.field)) { go(); return; }
    start(async () => {
      const r = await updatePoLineCellAction(l.id, cur.field, cur.draft);
      if (r?.error) { setError(t(r.error)); return; }
      setError(null);
      go();
      router.refresh();
    });
  };

  /** Collage d'un bloc copié depuis Excel (tabulations / retours à la ligne) à partir de la cellule active, sur les lignes modifiables. */
  const paste = (row: number, field: Field, text: string) => {
    const block = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((r) => r.split("\t"));
    const start0 = EDITABLE.indexOf(field);
    const ops: { id: string; field: Field; value: string }[] = [];
    let r = row;
    for (const cells of block) {
      while (r < lines.length && !editable(lines[r]!)) r++;
      if (r >= lines.length) break;
      cells.forEach((v, i) => { const f = EDITABLE[start0 + i]; if (f) ops.push({ id: lines[r]!.id, field: f, value: v.trim() }); });
      r++;
    }
    if (ops.length === 0) return;
    startTransition(async () => {
      let failed = 0;
      for (const o of ops) { const res = await updatePoLineCellAction(o.id, o.field, o.value); if (res?.error) failed++; }
      setError(failed ? t("purchases.grid.pasteErrors", { failed, total: ops.length }) : null);
      router.refresh();
    });
  };

  const onEditorKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); commit("down"); }
    else if (e.key === "Tab") { e.preventDefault(); commit("right"); }
    else if (e.key === "Escape") { e.preventDefault(); const c = edit; setEdit(null); setError(null); if (c) focusCell(c.row, c.field); }
  };

  const cell = (row: number, l: GridLine, f: Field, display: string, align: "left" | "right") => {
    const isEditing = edit?.row === row && edit.field === f;
    if (isEditing) {
      return (
        <td className="p-0 outline outline-2 -outline-offset-2 outline-accent">
          <input autoFocus aria-label={t(`purchases.grid.col.${f}`)} value={edit.draft} disabled={pending}
            onChange={(e) => setEdit({ ...edit, draft: e.target.value })} onKeyDown={onEditorKey} onBlur={() => commit(null)}
            className={cn("h-[34px] w-full bg-surface px-3 text-[13px] outline-none", align === "right" && "text-right")} />
        </td>
      );
    }
    if (!editable(l)) return <td className={cn("px-3", align === "right" && "text-right")}>{display}</td>;
    return (
      <td className="p-0">
        <button type="button" ref={(el) => { cells.current.set(`${row}:${f}`, el); }}
          aria-label={`${t(`purchases.grid.col.${f}`)} : ${display || "—"}`}
          onDoubleClick={() => setEdit({ row, field: f, draft: value(l, f) })}
          onPaste={(e) => { const text = e.clipboardData.getData("text/plain"); if (text.includes("\t") || text.includes("\n")) { e.preventDefault(); paste(row, f, text); } }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); setEdit({ row, field: f, draft: value(l, f) }); }
            else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); setEdit({ row, field: f, draft: e.key }); }
          }}
          className={cn("h-[34px] w-full px-3 hover:bg-surface-2 focus:bg-accent/10 focus:outline-none", align === "right" ? "text-right" : "text-left")}>
          {display || <span className="text-muted">—</span>}
        </button>
      </td>
    );
  };

  return (
    <>
      {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}
      <div className="max-h-[70vh] overflow-auto rounded-lg border border-border" tabIndex={-1}>
        <table className="w-full min-w-[1100px] border-collapse text-[13px] tabular-nums [&_td]:h-[34px] [&_td]:whitespace-nowrap [&_td]:border-b [&_td]:border-r [&_td]:border-border [&_td]:bg-surface [&_td:last-child]:border-r-0">
          <thead className="sticky top-0 z-10">
            <tr className="[&_th]:border-b [&_th]:border-border [&_th]:bg-surface-2 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted">
              <th>{t("purchases.grid.col.order")}</th><th>{t("purchases.grid.col.project")}</th><th>{t("purchases.grid.col.supplier")}</th>
              <th className="!text-right">#</th><th>{t("purchases.grid.col.designation")}</th><th className="!text-right">{t("purchases.grid.col.quantity")}</th>
              <th>{t("purchases.grid.col.unit")}</th><th className="!text-right">{t("purchases.grid.col.unit_price")}</th><th className="!text-right">{t("purchases.grid.col.tax_pct")}</th>
              <th className="!text-right">{t("purchases.grid.col.amount")}</th><th className="!text-right">{t("purchases.grid.col.received")}</th><th>{t("purchases.grid.col.currency")}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, row) => {
              const prev = lines[row - 1];
              const first = !prev || prev.poId !== l.poId;
              return (
                <tr key={l.id}>
                  <td className="px-3">{first ? <Link href={`/projects/${l.projectId}?tab=achats`} className="font-medium hover:underline">{l.reference}</Link> : null}
                    {first && <span className="ml-2 text-xs text-muted">{t(`enums.poStatus.${l.status}`)}</span>}</td>
                  <td className="px-3 font-mono text-xs text-muted">{first ? `${l.projectCode} · ${l.entity}` : ""}</td>
                  <td className="max-w-[200px] truncate px-3">{first ? l.supplier : ""}</td>
                  <td className="px-3 text-right text-muted">{l.lineNo}</td>
                  {cell(row, l, "designation", l.designation, "left")}
                  {cell(row, l, "quantity", num(l.quantity, 0), "right")}
                  {cell(row, l, "unit", l.unit ?? "", "left")}
                  {cell(row, l, "unit_price", num(l.unitPrice), "right")}
                  {cell(row, l, "tax_pct", num(l.taxPct, 0), "right")}
                  <td className="px-3 text-right font-medium">{num(l.amountHt)}</td>
                  <td className={cn("px-3 text-right", Number(l.receivedQty) > 0 && Number(l.receivedQty) < Number(l.quantity) ? "text-warn" : "text-muted")}>{num(l.receivedQty, 0)}</td>
                  <td className="px-3 text-muted">{l.currency}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
