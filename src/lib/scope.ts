import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { dbAsCurrentUser, requireUser } from "@/lib/auth/session";
import { parseScope, scoped, SCOPE_DIMS, type Scope, type ScopeDim } from "@/lib/domain/scope";

export const SCOPE_COOKIE = "kbio_scope";

export interface ScopeState { scope: Scope; labels: Partial<Record<ScopeDim, string>> }

/** Périmètre courant (cookie, espace actif) et libellés lisibles (code entité, code projet), une fois par requête. */
export const getScope = cache(async (): Promise<ScopeState> => {
  const user = await requireUser();
  const scope = parseScope((await cookies()).get(SCOPE_COOKIE)?.value, user.tenantId);
  const labels: ScopeState["labels"] = {};
  if (scope.country) labels.country = scope.country;
  if (scope.period) labels.period = scope.period;
  if (scope.entity || scope.project) {
    await dbAsCurrentUser(async (tx) => {
      if (scope.entity) {
        const [e] = await tx`SELECT code FROM legal_entities WHERE id = ${scope.entity}`;
        if (e) labels.entity = String(e.code); else delete scope.entity;
      }
      if (scope.project) {
        const [p] = await tx`SELECT code FROM projects WHERE id = ${scope.project}`;
        if (p) labels.project = String(p.code); else delete scope.project; // projet invisible pour ce rôle : ignoré
      }
    });
  }
  return { scope, labels };
});

/** Valeurs effectives des dimensions demandées par une page, et celles qui viennent du périmètre (pour l'indiquer). */
export async function scopedFilters<D extends ScopeDim>(sp: Record<string, string | string[] | undefined>, dims: readonly D[]) {
  const { scope, labels } = await getScope();
  const values = {} as Record<D, string | null>;
  const applied: { dim: ScopeDim; label: string }[] = [];
  for (const d of SCOPE_DIMS) {
    if (!(dims as readonly string[]).includes(d)) continue;
    const r = scoped(sp, scope, d);
    values[d as D] = r.value;
    if (r.fromScope) applied.push({ dim: d, label: labels[d] ?? r.value! });
  }
  return { ...values, applied };
}
