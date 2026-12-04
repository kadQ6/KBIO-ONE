/** Import de devis tabulaires (XLSX/CSV) : détection de colonnes, aperçu, provenance ligne par ligne. */
import { parseLooseNumber } from "./money";

export const IMPORT_FIELDS = ["reference", "designation", "quantity", "unit", "unit_price", "discount_pct", "tax_pct", "total"] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export type Mapping = Partial<Record<ImportField, number>>;

const SYNONYMS: Record<ImportField, string[]> = {
  reference: ["ref", "reference", "référence", "code", "article", "part number", "pn", "sku", "item code", "code article"],
  designation: ["designation", "désignation", "description", "libelle", "libellé", "produit", "item", "article description"],
  quantity: ["qte", "qté", "quantite", "quantité", "qty", "quantity", "nb"],
  unit: ["unite", "unité", "unit", "uom", "u"],
  unit_price: ["pu", "prix unitaire", "unit price", "p.u.", "pu ht", "prix ht", "price"],
  discount_pct: ["remise", "discount", "remise %", "rabais"],
  tax_pct: ["tva", "vat", "taxe", "tax", "tva %"],
  total: ["total", "montant", "total ht", "amount", "montant ht"],
};

const norm = (s: unknown) => String(s ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\./g, "").replace(/[^a-z0-9% ]/g, " ").replace(/\s+/g, " ").trim();

/** Cherche la ligne d'en-tête (parmi les 15 premières) et propose un mapping. */
export function detectMapping(rows: unknown[][]): { headerRow: number; mapping: Mapping } {
  let best = { headerRow: 0, mapping: {} as Mapping, score: 0 };
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const mapping: Mapping = {};
    let score = 0;
    (rows[i] ?? []).forEach((cell, col) => {
      const c = norm(cell);
      if (!c) return;
      // Correspondance exacte prioritaire, sinon synonyme contenu le plus long (« unit price » → PU, pas unité)
      let best: { f: ImportField; w: number } | null = null;
      for (const f of IMPORT_FIELDS) {
        if (mapping[f] !== undefined) continue;
        for (const syn of SYNONYMS[f]) {
          const n = norm(syn);
          const w = c === n ? 1000 + n.length : n.length > 3 && c.includes(n) ? n.length : 0;
          if (w > (best?.w ?? 0)) best = { f, w };
        }
      }
      if (best) { mapping[best.f] = col; score++; }
    });
    if (score > best.score) best = { headerRow: i, mapping, score };
  }
  return { headerRow: best.headerRow, mapping: best.mapping };
}

export interface ParsedLine {
  line_no: number; reference: string | null; designation: string; quantity: string; unit: string | null; unit_price: string;
  discount_pct: string; tax_pct: string; is_option: boolean; is_accessory: boolean;
  provenance: { sheet: string | null; row: number; file: string | null }; confidence: number; warnings: string[];
}

const OPTION_RE = /\b(option|optionnel|optional)\b/i;
const ACCESSORY_RE = /\b(accessoire|accessory|consommable|consumable)\b/i;

/**
 * Convertit les lignes au-delà de l'en-tête. Ignore les lignes sans désignation ou sans prix (sous-totaux, titres).
 * PU manquant mais total + quantité présents → PU déduit (confiance réduite). Total incohérent → avertissement.
 */
export function parseRows(rows: unknown[][], headerRow: number, mapping: Mapping, ctx: { sheet?: string | null; file?: string | null } = {}): ParsedLine[] {
  const out: ParsedLine[] = [];
  const get = (r: unknown[], f: ImportField) => (mapping[f] === undefined ? undefined : r[mapping[f]!]);
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const designation = String(get(r, "designation") ?? "").trim();
    if (!designation) continue;
    const warnings: string[] = [];
    let confidence = 1;
    const qty = parseLooseNumber(get(r, "quantity"));
    let pu = parseLooseNumber(get(r, "unit_price"));
    const total = parseLooseNumber(get(r, "total"));
    const quantity = qty.value ?? null;
    if (!pu.value && total.value && quantity && !quantity.isZero()) {
      pu = { value: total.value.div(quantity), ambiguous: false };
      warnings.push("unitPriceDerived");
      confidence -= 0.2;
    }
    if (!pu.value) continue;
    if (/^(sous[- ]?total|total|subtotal)/i.test(designation)) continue;
    if (!quantity) { warnings.push("quantityDefaulted"); confidence -= 0.3; }
    if (qty.ambiguous || pu.ambiguous) { warnings.push("ambiguousNumber"); confidence -= 0.2; }
    const disc = parseLooseNumber(get(r, "discount_pct")).value;
    const tax = parseLooseNumber(get(r, "tax_pct")).value;
    const q = quantity ?? pu.value.mul(0).plus(1);
    if (total.value && !warnings.includes("unitPriceDerived")) {
      const expected = q.mul(pu.value).mul(1 - (disc?.toNumber() ?? 0) / 100);
      if (expected.minus(total.value).abs().gt(expected.abs().mul(0.01).plus(0.01))) { warnings.push("totalMismatch"); confidence -= 0.2; }
    }
    const ref = get(r, "reference");
    out.push({
      line_no: out.length + 1,
      reference: ref === undefined || ref === null || String(ref).trim() === "" ? null : String(ref).trim().slice(0, 200),
      designation: designation.slice(0, 1000),
      quantity: q.toString(),
      unit: mapping.unit !== undefined ? String(get(r, "unit") ?? "").trim() || null : null,
      unit_price: pu.value.toString(),
      discount_pct: disc && disc.gte(0) && disc.lte(100) ? disc.toString() : "0",
      tax_pct: tax && tax.gte(0) && tax.lte(100) ? tax.toString() : "0",
      is_option: OPTION_RE.test(designation),
      is_accessory: ACCESSORY_RE.test(designation),
      provenance: { sheet: ctx.sheet ?? null, row: i + 1, file: ctx.file ?? null },
      confidence: Math.max(0, Math.round(confidence * 1000) / 1000),
      warnings,
    });
  }
  return out;
}
