/**
 * Extraction de lignes de devis depuis un tableau (XLSX/CSV) : détection de l'en-tête, correspondance
 * des colonnes, normalisation des nombres FR/EN, provenance (n° de ligne) et indice de confiance.
 * Toute extraction reste une proposition affichée en aperçu avant enregistrement.
 */
import Decimal from "decimal.js";

export const COLUMN_KEYS = ["reference", "designation", "quantity", "unit", "unit_price", "discount_pct", "tax_rate_pct", "total"] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];
export type Mapping = Partial<Record<ColumnKey, number>>;

export interface SheetRow { row: number; cells: string[] }

const SYNONYMS: Record<ColumnKey, RegExp> = {
  reference: /^(ref|réf|reference|référence|code|article|part ?(no|number|n°)|sku|item ?code|catalog)/i,
  designation: /(désignation|designation|description|libellé|libelle|produit|product|article description|item$|intitulé)/i,
  quantity: /^(qt[ée]?|qty|quantit[ée]|quantity|nb|nombre|qte)\b/i,
  unit: /^(unit[ée]?|u\.?|uom|unit of measure)$/i,
  unit_price: /(p\.?\s?u\.?|prix unitaire|unit ?price|price ?\/ ?unit|pu ht|prix u|tarif|unit cost)/i,
  discount_pct: /(remise|discount|rabais)/i,
  tax_rate_pct: /(tva|vat|tax)/i,
  total: /(total|montant|amount|prix total|line total)/i,
};

function clean(v: string): string {
  return v.replace(/\s+/g, " ").trim();
}

/** Nombre FR/EN : « 1 234,56 », « 1.234,56 », « 1,234.56 », « €1200 », « 20 % ». Retourne une chaîne décimale ou null. */
export function parseNumber(input: string | number | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? new Decimal(input).toString() : null;
  let s = input.replace(/[\s  ]/g, "").replace(/[€$£%]|EUR|USD|DJF|RWF|XOF|XAF|FCFA|HT|TTC/gi, "");
  if (!s) return null;
  const neg = /^\(.*\)$/.test(s) || s.startsWith("-");
  s = s.replace(/[()\-+]/g, "");
  if (!/^[\d.,']+$/.test(s)) return null;
  s = s.replace(/'/g, "");
  const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    // le dernier séparateur est le séparateur décimal
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    // virgule seule : décimale sauf motif de milliers (1,234 ou 1,234,567)
    s = /^\d{1,3}(,\d{3})+$/.test(s) && s.split(",").length > 2 ? s.replace(/,/g, "") : s.replace(/,/g, ".");
    if ((s.match(/\./g) ?? []).length > 1) return null;
  } else if ((s.match(/\./g) ?? []).length > 1) {
    s = s.replace(/\./g, "");
  }
  if (!/^\d*\.?\d+$|^\d+\.?$/.test(s)) return null;
  const d = new Decimal(s);
  return (neg ? d.neg() : d).toString();
}

/** Détecte la ligne d'en-tête (parmi les 30 premières) et la correspondance des colonnes. */
export function detectColumns(rows: SheetRow[]): { headerIndex: number; mapping: Mapping } | null {
  let best: { headerIndex: number; mapping: Mapping; score: number } | null = null;
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const mapping: Mapping = {};
    rows[i]!.cells.forEach((raw, col) => {
      const h = clean(raw);
      if (!h || h.length > 60) return;
      for (const key of COLUMN_KEYS) {
        if (mapping[key] !== undefined) continue;
        if (SYNONYMS[key].test(h)) {
          // « Prix total » ne doit pas devenir le prix unitaire ; « Description article » pas la référence
          if (key === "unit_price" && /total/i.test(h)) continue;
          if (key === "reference" && SYNONYMS.designation.test(h) && !/^r[ée]f/i.test(h)) continue;
          if (key === "total" && Object.values(mapping).includes(col)) continue;
          mapping[key] = col;
          break;
        }
      }
    });
    const score = Object.keys(mapping).length + (mapping.designation !== undefined ? 2 : 0) + (mapping.unit_price !== undefined || mapping.total !== undefined ? 2 : 0);
    if (mapping.designation !== undefined && (mapping.unit_price !== undefined || mapping.total !== undefined) && (!best || score > best.score)) {
      best = { headerIndex: i, mapping, score };
    }
  }
  return best ? { headerIndex: best.headerIndex, mapping: best.mapping } : null;
}

export interface ExtractedLine {
  line_no: number;
  reference: string | null;
  designation: string;
  quantity: string;
  unit: string | null;
  unit_price: string;
  discount_pct: string;
  tax_rate_pct: string;
  is_option: boolean;
  is_accessory: boolean;
  source_row: number;
  source_text: string;
  confidence: number;
  warnings: ("noQuantity" | "priceFromTotal" | "totalMismatch" | "noTotal")[];
}

const SKIP = /^(sous[- ]?total|total|montant total|net à payer|tva|vat|frais de port|grand total|subtotal|remise globale)\b/i;

/** Extrait les lignes de devis sous l'en-tête. Les lignes de totaux et vides sont ignorées. */
export function extractLines(rows: SheetRow[], headerIndex: number, mapping: Mapping): ExtractedLine[] {
  const out: ExtractedLine[] = [];
  const get = (r: SheetRow, k: ColumnKey) => (mapping[k] === undefined ? "" : clean(r.cells[mapping[k]!] ?? ""));
  for (const r of rows.slice(headerIndex + 1)) {
    const designation = get(r, "designation");
    const reference = get(r, "reference") || null;
    if (!designation || SKIP.test(designation) || (reference && SKIP.test(reference))) continue;
    const warnings: ExtractedLine["warnings"] = [];
    let qty = parseNumber(get(r, "quantity"));
    let pu = parseNumber(get(r, "unit_price"));
    const total = parseNumber(get(r, "total"));
    const discount = parseNumber(get(r, "discount_pct")) ?? "0";
    const tax = parseNumber(get(r, "tax_rate_pct")) ?? "0";
    if (!pu && !total) continue; // ligne de titre / commentaire
    if (!qty || new Decimal(qty).lte(0)) { qty = "1"; warnings.push("noQuantity"); }
    let confidence = 1;
    if (!pu && total) {
      pu = new Decimal(total).div(qty).toDecimalPlaces(4).toString();
      warnings.push("priceFromTotal");
      confidence = 0.6;
    } else if (pu && total) {
      const expected = new Decimal(qty).mul(pu).mul(new Decimal(1).minus(new Decimal(discount).div(100)));
      const t = new Decimal(total);
      const ok = expected.minus(t).abs().lte(Decimal.max(new Decimal("0.02"), t.abs().mul("0.01")))
        // certains devis mettent le total TTC
        || expected.mul(new Decimal(1).plus(new Decimal(tax).div(100))).minus(t).abs().lte(Decimal.max(new Decimal("0.02"), t.abs().mul("0.01")));
      if (!ok) { warnings.push("totalMismatch"); confidence = 0.4; }
    } else {
      warnings.push("noTotal");
      confidence = 0.8;
    }
    if (warnings.includes("noQuantity")) confidence = Math.min(confidence, 0.5);
    if (new Decimal(pu!).lt(0)) continue;
    const pct = (v: string) => Decimal.min(100, Decimal.max(0, new Decimal(v))).toString();
    out.push({
      line_no: out.length + 1,
      reference, designation: designation.slice(0, 1000), quantity: qty, unit: get(r, "unit") || null, unit_price: pu!,
      discount_pct: pct(discount), tax_rate_pct: pct(tax),
      is_option: /\boption(nel)?\b/i.test(designation), is_accessory: /\baccessoire|accessory\b/i.test(designation),
      source_row: r.row, source_text: r.cells.map(clean).filter(Boolean).join(" | ").slice(0, 1000),
      confidence, warnings,
    });
  }
  return out;
}

/** Lecture CSV (séparateur ; , ou tabulation détecté, guillemets gérés). */
export function readCsv(text: string): SheetRow[] {
  const firstLines = text.split(/\r?\n/).slice(0, 10).join("\n");
  const sep = [";", "\t", ","].map((c) => ({ c, n: firstLines.split(c).length })).sort((a, b) => b.n - a.n)[0]!.c;
  const rows: SheetRow[] = [];
  let cur: string[] = [], field = "", quoted = false, rowNo = 1;
  const push = () => { cur.push(field); field = ""; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) push();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      push();
      if (cur.some((c) => c.trim())) rows.push({ row: rowNo, cells: cur });
      cur = []; rowNo++;
    } else field += ch;
  }
  push();
  if (cur.some((c) => c.trim())) rows.push({ row: rowNo, cells: cur });
  return rows;
}

/** Lecture XLSX : feuille contenant le plus de lignes ; valeurs calculées des formules. */
export async function readXlsx(buffer: ArrayBuffer): Promise<SheetRow[]> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  let best: SheetRow[] = [];
  wb.eachSheet((ws) => {
    const rows: SheetRow[] = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => { cells[col - 1] = cellText(cell.value); });
      for (let i = 0; i < cells.length; i++) cells[i] ??= "";
      if (cells.some((c) => c.trim())) rows.push({ row: rowNumber, cells });
    });
    if (rows.length > best.length) best = rows;
  });
  return best;
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "1" : "0";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: string; error?: string };
    if (o.richText) return o.richText.map((t) => t.text).join("");
    if ("result" in o) return cellText(o.result);
    if (o.text) return o.text;
  }
  return "";
}
