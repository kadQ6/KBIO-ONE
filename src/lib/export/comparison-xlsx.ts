import "server-only";
import ExcelJS from "exceljs";
import Decimal from "decimal.js";
import { lineNet } from "@/lib/domain/business";
import type { ComparisonData } from "@/lib/queries/business";

const FLAG: Record<string, string> = { missing: "Non chiffré", qtyDiff: "Quantité différente", duplicate: "Plusieurs lignes", proposed: "Rapprochement à valider" };

/**
 * Classeur modifiable : une ligne par besoin, colonnes par devis (référence et désignation fournisseur,
 * quantité, PU devise, PU et total convertis), totaux et coût rendu en formules, conditions commerciales,
 * lignes hors périmètre. Les montants sont écrits en nombres (pas de texte) pour rester calculables.
 */
export async function buildComparisonWorkbook(d: ComparisonData): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "K'BIO ONE";
  wb.created = new Date();
  const ref = d.rfq.currency;
  const ws = wb.addWorksheet("Comparatif", { views: [{ state: "frozen", xSplit: 5, ySplit: 3 }] });
  ws.addRow([`${d.rfq.opp_code} — ${d.rfq.opp_title}`, "", "", "", `Consultation : ${d.rfq.title}${d.rfq.lot ? ` (${d.rfq.lot})` : ""}`, "", `Devise de référence : ${ref}`]);
  ws.getRow(1).font = { bold: true };
  const head1: string[] = ["", "", "", "", ""];
  const head2 = ["N°", "Référence", "Désignation", "Qté", "Unité"];
  const COLS = 7;
  for (const q of d.quotes) {
    head1.push(`${q.supplier}${q.is_variant ? ` (variante ${q.variant_label ?? ""})` : ""} — ${q.currency} × ${Number(q.fx_rate)}`, ...Array(COLS - 1).fill(""));
    head2.push("Réf. fournisseur", "Désignation fournisseur", "Qté", `PU (${q.currency})`, `PU (${ref})`, `Total (${ref})`, "Contrôle");
  }
  ws.addRow(head1);
  ws.addRow(head2);
  [2, 3].forEach((r) => (ws.getRow(r).font = { bold: true }));
  d.quotes.forEach((_, i) => ws.mergeCells(2, 6 + i * COLS, 2, 5 + (i + 1) * COLS));

  const firstData = 4;
  for (const row of d.cmp.rows) {
    const vals: (string | number | null)[] = [row.req.line_no, row.req.reference ?? "", row.req.designation, Number(row.req.quantity), row.req.unit ?? ""];
    for (const q of d.quotes) {
      const c = row.cells[q.id]!;
      const ls = c.lines;
      const qty = ls.reduce((s, l) => s.plus(l.quantity), new Decimal(0));
      const net = ls.reduce((s, l) => s.plus(lineNet(l)), new Decimal(0));
      vals.push(
        ls.map((l) => l.reference ?? "").filter(Boolean).join(" + "),
        ls.map((l) => l.designation).join(" + "),
        ls.length ? qty.toNumber() : null,
        ls.length && !qty.isZero() ? net.div(qty).toDecimalPlaces(4).toNumber() : null,
        c.unitRef !== null ? Number(c.unitRef) : null,
        c.netRef !== null ? Number(c.netRef) : null,
        [c.best ? "Mieux-disant" : "", ...c.flags.map((f) => FLAG[f])].filter(Boolean).join(", "),
      );
    }
    const r = ws.addRow(vals);
    d.quotes.forEach((q, i) => {
      const c = row.cells[q.id]!;
      if (c.best) r.getCell(6 + i * COLS + 4).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9F2E3" } };
      if (c.flags.includes("missing")) r.getCell(6 + i * COLS + 6).font = { color: { argb: "FFB42318" } };
    });
  }
  const lastData = firstData + d.cmp.rows.length - 1;
  const totalRows: [string, (q: ComparisonData["quotes"][number], col: string) => ExcelJS.CellValue][] = [
    [`Total besoins couverts (${ref})`, (_q, col) => (d.cmp.rows.length ? { formula: `SUM(${col}${firstData}:${col}${lastData})` } : 0)],
    [`Total devis hors options (${ref})`, (q) => Number(d.cmp.totals[q.id]!.netRef)],
    [`Fret (${ref})`, (q) => Number(d.cmp.totals[q.id]!.freightRef)],
    [`Droits estimés (${ref})`, (q) => Number(d.cmp.totals[q.id]!.customsRef)],
    [`Coût rendu (${ref})`, (q) => Number(d.cmp.totals[q.id]!.landedRef)],
    ["Couverture des besoins", (q) => `${d.cmp.totals[q.id]!.coverage} % (${d.cmp.totals[q.id]!.missing} manquant(s))`],
    [`Options non incluses (${q0(d)})`, (q) => Number(d.cmp.totals[q.id]!.options)],
  ];
  ws.addRow([]);
  for (const [label, fn] of totalRows) {
    const vals: ExcelJS.CellValue[] = ["", "", label, "", ""];
    d.quotes.forEach((q, i) => {
      const col = ws.getColumn(6 + i * COLS + 5).letter;
      vals.push("", "", "", "", "", fn(q, col), "");
    });
    ws.addRow(vals).font = { bold: true };
  }
  ws.columns.forEach((c, i) => { c.width = i === 2 ? 40 : i % COLS === 6 ? 32 : 14; });
  ws.eachRow((r) => r.eachCell((cell) => { if (typeof cell.value === "number") cell.numFmt = "#,##0.00"; }));

  const terms = wb.addWorksheet("Conditions");
  terms.addRow(["Critère", ...d.quotes.map((q) => q.supplier)]).font = { bold: true };
  const T = (label: string, f: (q: ComparisonData["quotes"][number]) => unknown) => terms.addRow([label, ...d.quotes.map((q) => (f(q) ?? "") as string)]);
  T("Référence devis", (q) => q.reference);
  T("Validité", (q) => (q.valid_until ? String(q.valid_until instanceof Date ? q.valid_until.toISOString().slice(0, 10) : q.valid_until) : ""));
  T("Devise / taux vers " + ref, (q) => `${q.currency} × ${Number(q.fx_rate)}${q.fx_date ? ` (${String(q.fx_date instanceof Date ? q.fx_date.toISOString().slice(0, 10) : q.fx_date)})` : ""}${q.fx_source ? ` — ${q.fx_source}` : ""}`);
  T("Incoterm", (q) => q.incoterm);
  T("Paiement", (q) => q.payment_terms);
  T("Délai (semaines)", (q) => q.delivery_weeks);
  T("Garantie (mois)", (q) => q.warranty_months);
  T("Formation incluse", (q) => (q.training_included ? "Oui" : "Non"));
  T("SAV", (q) => q.after_sales);
  T("Conformité", (q) => q.conformity);
  T("Source", (q) => q.source_kind);
  terms.columns.forEach((c, i) => { c.width = i === 0 ? 28 : 30; });

  const extra = wb.addWorksheet("Hors périmètre");
  extra.addRow(["Fournisseur", "Réf.", "Désignation", "Qté", "PU (devise)", "Nature", "Ligne source"]).font = { bold: true };
  for (const q of d.quotes) {
    for (const l of d.cmp.unmatched[q.id] ?? []) {
      extra.addRow([q.supplier, l.reference ?? "", l.designation, Number(l.quantity), Number(l.unit_price), l.is_option ? "Option" : l.is_accessory ? "Accessoire" : "Non rattachée", (l as { source_row?: number }).source_row ?? ""]);
    }
  }
  extra.columns.forEach((c, i) => { c.width = i === 2 ? 50 : 16; });
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

function q0(d: ComparisonData) {
  return d.quotes.length === 1 ? d.quotes[0]!.currency : "devise du devis";
}
