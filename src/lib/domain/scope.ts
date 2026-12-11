/**
 * Périmètre de travail global (entité, pays, projet, période), mémorisé par navigateur et par espace.
 * Il préremplit les filtres des listes qui le prennent en charge ; un filtre présent dans l'URL (même vide = « tous »)
 * l'emporte toujours. Aucune donnée n'est masquée ailleurs : le périmètre n'est pas une règle de sécurité.
 */
export const SCOPE_DIMS = ["entity", "country", "project", "period"] as const;
export type ScopeDim = (typeof SCOPE_DIMS)[number];
export const SCOPE_PERIODS = ["30j", "90j", "12m", "annee"] as const;
export type ScopePeriod = (typeof SCOPE_PERIODS)[number];
export type Scope = { entity?: string; country?: string; project?: string; period?: ScopePeriod };
/** Paramètre d'URL qui remplace chaque dimension sur une page (« periode » : « period » sert déjà à la TVA). */
export const SCOPE_PARAM: Record<ScopeDim, string> = { entity: "entity", country: "country", project: "project", period: "periode" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const valid: Record<ScopeDim, (v: string) => boolean> = {
  entity: (v) => UUID.test(v),
  country: (v) => /^[A-Z]{2}$/.test(v),
  project: (v) => UUID.test(v),
  period: (v) => (SCOPE_PERIODS as readonly string[]).includes(v),
};

export function cleanScope(input: Record<string, unknown>): Scope {
  const out: Record<string, string> = {};
  for (const d of SCOPE_DIMS) {
    const v = typeof input[d] === "string" ? (input[d] as string).trim() : "";
    if (v && valid[d](v)) out[d] = v;
  }
  return out as Scope;
}

/** Cookie illisible, d'un autre espace ou falsifié → périmètre vide. */
export function parseScope(raw: string | undefined, tenantId: string): Scope {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    return o && o.t === tenantId ? cleanScope(o) : {};
  } catch {
    return {};
  }
}

export function serializeScope(s: Scope, tenantId: string): string {
  return JSON.stringify({ t: tenantId, ...cleanScope(s) });
}

export function isEmptyScope(s: Scope): boolean {
  return SCOPE_DIMS.every((d) => !s[d]);
}

/** Valeur effective d'une dimension sur une page : l'URL d'abord (clé présente, même vide), sinon le périmètre. */
export function scoped(sp: Record<string, string | string[] | undefined>, scope: Scope, dim: ScopeDim): { value: string | null; fromScope: boolean } {
  const param = SCOPE_PARAM[dim];
  if (param in sp && sp[param] !== undefined) {
    const raw = sp[param];
    const v = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? "";
    return { value: v && valid[dim](v) ? v : null, fromScope: false };
  }
  const v = scope[dim] ?? null;
  return { value: v, fromScope: v !== null };
}

/** Début de la période (date ISO incluse) ; null = pas de borne. */
export function periodStart(p: string | null, today: string): string | null {
  if (!p) return null;
  const d = new Date(`${today}T00:00:00Z`);
  if (p === "30j") d.setUTCDate(d.getUTCDate() - 30);
  else if (p === "90j") d.setUTCDate(d.getUTCDate() - 90);
  else if (p === "12m") d.setUTCFullYear(d.getUTCFullYear() - 1);
  else if (p === "annee") return `${today.slice(0, 4)}-01-01`;
  else return null;
  return d.toISOString().slice(0, 10);
}
