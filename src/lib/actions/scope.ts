"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { dbAsCurrentUser, requireUser } from "@/lib/auth/session";
import { cleanScope, serializeScope } from "@/lib/domain/scope";
import { SCOPE_COOKIE } from "@/lib/scope";
import type { ActionState } from "./result";

const YEAR = 365 * 24 * 3600;

/** Enregistre le périmètre de travail (cookie du navigateur, propre à l'espace actif). Pas une règle d'accès. */
export async function setScopeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser();
  const s = cleanScope(Object.fromEntries(["entity", "country", "project", "period"].map((k) => [k, String(form.get(k) ?? "")])));
  (await cookies()).set(SCOPE_COOKIE, serializeScope(s, user.tenantId), { path: "/", maxAge: YEAR, sameSite: "lax", httpOnly: true });
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function clearScopeAction(): Promise<ActionState> {
  await requireUser();
  (await cookies()).delete(SCOPE_COOKIE);
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Choix proposés (sous RLS) : entités, pays connus, projets non clos visibles. Chargés à l'ouverture du panneau. */
export async function loadScopeOptionsAction(): Promise<{ entities: { value: string; label: string }[]; countries: string[]; projects: { value: string; label: string }[] }> {
  return dbAsCurrentUser(async (tx) => {
    const entities = await tx`SELECT id, code, name FROM legal_entities WHERE archived_at IS NULL ORDER BY code`;
    const countries = await tx`SELECT DISTINCT country FROM (SELECT country FROM legal_entities UNION SELECT country FROM projects UNION SELECT country FROM opportunities) c
      WHERE country IS NOT NULL ORDER BY country`;
    // Tous les projets actifs : aucun projet ne doit être impossible à choisir dans le périmètre
    const projects = await tx`SELECT id, code, title FROM projects WHERE archived_at IS NULL AND status NOT IN ('annule') ORDER BY code`;
    return {
      entities: entities.map((e) => ({ value: String(e.id), label: `${e.code} — ${e.name}` })),
      countries: countries.map((c) => String(c.country)),
      projects: projects.map((p) => ({ value: String(p.id), label: `${p.code} — ${p.title}` })),
    };
  });
}
