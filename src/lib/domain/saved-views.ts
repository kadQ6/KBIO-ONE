/** Normalise la requête d'une liste avant enregistrement : sans pagination ni remise à zéro, triée, bornée. */
export function normalizeViewQuery(raw: string): string {
  const p = new URLSearchParams(raw.startsWith("?") ? raw.slice(1) : raw);
  const out = new URLSearchParams();
  for (const [k, v] of [...p.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (k === "page" || k === "reset" || v === "" || !/^[a-z_]{1,30}$/.test(k)) continue;
    out.append(k, v.slice(0, 200));
  }
  return out.toString().slice(0, 1000);
}
