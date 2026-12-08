/**
 * Import / export de données tabulaires (Excel, CSV) — calculs purs, testés.
 * Utilisé par le moteur générique fondé sur RECORD_DEFS (src/lib/data-io/*).
 */

/** Normalise un en-tête ou un libellé : minuscules, sans accents ni ponctuation. */
export function norm(s: unknown): string {
  return String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export interface IoField { name: string; labels: string[] }

/** Trouve la ligne d'en-tête (parmi les 15 premières) qui reconnaît le plus de champs. */
export function detectHeaderRow(rows: unknown[][], fields: IoField[]): number {
  let best = 0, bestScore = -1;
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const score = Object.keys(autoMap((rows[i] ?? []).map((c) => String(c ?? "")), fields)).length;
    if (score > bestScore) { best = i; bestScore = score; }
  }
  return best;
}

/** Associe chaque champ à une colonne : nom technique ou libellé (exact, normalisé). Une colonne ne sert qu'une fois. */
export function autoMap(header: string[], fields: IoField[]): Record<string, number> {
  const out: Record<string, number> = {};
  const used = new Set<number>();
  const cols = header.map(norm);
  for (const f of fields) {
    const keys = [f.name, ...f.labels].map(norm).filter(Boolean);
    const i = cols.findIndex((c, idx) => !used.has(idx) && c !== "" && keys.includes(c));
    if (i >= 0) { out[f.name] = i; used.add(i); }
  }
  return out;
}

/** Nombre « à la française » ou anglais : 1 234,56 · 1,234.56 · 1234.56 · 12 %. null si vide ; NaN si illisible. */
export function parseNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return v;
  let s = String(v).trim().replace(/[\s  ]/g, "").replace(/%$/, "").replace(/[€$£]|EUR|USD|DJF|RWF/gi, "");
  if (s === "") return null;
  if (s.includes(",") && s.includes(".")) s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (s.includes(",")) s = s.replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

/** Date en AAAA-MM-JJ : ISO, JJ/MM/AAAA, JJ-MM-AAAA, JJ.MM.AAAA, numéro de série Excel. null si vide ; "" si illisible. */
export function parseDate(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number" && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return valid(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
  if (m) { const y = +m[3]! < 100 ? 2000 + +m[3]! : +m[3]!; return valid(y, +m[2]!, +m[1]!); }
  return "";
}
function valid(y: number, mo: number, d: number): string {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : "";
}

export function parseBool(v: unknown): boolean | null {
  const n = norm(v);
  if (n === "") return null;
  if (["oui", "o", "yes", "y", "vrai", "true", "1", "x"].includes(n)) return true;
  if (["non", "n", "no", "faux", "false", "0"].includes(n)) return false;
  return null;
}

/** Liste séparée par ; , ou retour à la ligne. */
export function parseList(v: unknown): string[] {
  return String(v ?? "").split(/[;,\n]/).map((x) => x.trim()).filter(Boolean);
}

/** Valeur d'une liste fermée : code technique ou libellé affiché. */
export function matchOption(v: unknown, options: { value: string; label: string }[]): string | null {
  const n = norm(v);
  if (!n) return null;
  return options.find((o) => norm(o.value) === n || norm(o.label) === n)?.value ?? null;
}

/**
 * Référence vers un autre enregistrement (projet, organisation, utilisateur…) : libellé complet, ou l'une de ses parties
 * « CODE — Nom ». Ambiguïté (plusieurs correspondances) → null.
 */
export function matchReference(v: unknown, options: { value: string; label: string }[]): string | null {
  const n = norm(v);
  if (!n) return null;
  if (options.some((o) => o.value === String(v).trim())) return String(v).trim();
  const exact = options.filter((o) => norm(o.label) === n);
  if (exact.length === 1) return exact[0]!.value;
  const part = options.filter((o) => o.label.split(/\s+[—–-]\s+|\s*\(|\s*·\s*/).some((p) => norm(p) === n));
  return part.length === 1 ? part[0]!.value : null;
}

/** CSV lisible par Excel en français : BOM UTF-8, séparateur « ; », guillemets si nécessaire. */
export function toCsv(header: string[], rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    if (v === null || v === undefined) return "";
    const s = typeof v === "number" ? String(v).replace(".", ",") : String(v);
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + [header, ...rows].map((r) => r.map(cell).join(";")).join("\r\n") + "\r\n";
}

/** Nom de fichier sûr : lettres, chiffres, tirets. */
export function safeFileName(s: string): string {
  return norm(s).replace(/ /g, "-").slice(0, 60) || "export";
}
