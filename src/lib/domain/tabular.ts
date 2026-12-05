/** Outils génériques d'import tabulaire : normalisation d'en-têtes et détection de colonnes par synonymes. */

export const normHeader = (s: unknown) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/\./g, "").replace(/[^a-z0-9% ]/g, " ").replace(/\s+/g, " ").trim();

/**
 * Cherche la ligne d'en-tête (15 premières lignes) maximisant le nombre de colonnes reconnues.
 * Correspondance exacte prioritaire, sinon synonyme contenu le plus long (> 3 caractères).
 */
export function detectColumns<F extends string>(rows: unknown[][], fields: readonly F[], synonyms: Record<F, string[]>): { headerRow: number; mapping: Partial<Record<F, number>> } {
  let best = { headerRow: 0, mapping: {} as Partial<Record<F, number>>, score: 0 };
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const mapping: Partial<Record<F, number>> = {};
    let score = 0;
    (rows[i] ?? []).forEach((cell, col) => {
      const c = normHeader(cell);
      if (!c) return;
      let hit: { f: F; w: number } | null = null;
      for (const f of fields) {
        if (mapping[f] !== undefined) continue;
        for (const syn of synonyms[f]) {
          const n = normHeader(syn);
          const w = c === n ? 1000 + n.length : n.length > 3 && c.includes(n) ? n.length : 0;
          if (w > (hit?.w ?? 0)) hit = { f, w };
        }
      }
      if (hit) { mapping[hit.f] = col; score++; }
    });
    if (score > best.score) best = { headerRow: i, mapping, score };
  }
  return { headerRow: best.headerRow, mapping: best.mapping };
}

/** Date tolérante : AAAA-MM-JJ, JJ/MM/AAAA, JJ-MM-AAAA, JJ.MM.AAAA. Renvoie null si invalide. */
export function parseLooseDate(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (r) { y = +r[1]!; m = +r[2]!; d = +r[3]!; }
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) { d = +r[1]!; m = +r[2]!; y = +r[3]!; }
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}
