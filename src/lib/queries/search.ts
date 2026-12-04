/** Construit une requête tsquery préfixée, normalisée (minuscules, sans accents côté SQL). */
export function toPrefixQuery(input: string): string | null {
  const tokens = input
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 1)
    .slice(0, 8);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `${t}:*`).join(" & ");
}
