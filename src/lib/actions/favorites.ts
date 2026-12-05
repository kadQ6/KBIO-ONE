"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { normalizeViewQuery } from "@/lib/domain/saved-views";
import { FAVORITE_KINDS } from "@/lib/queries/favorites";
import { mapError, type ActionState } from "./result";

const TABLE = { project: "projects", opportunity: "opportunities", equipment: "equipment" } as const;

/** Ajoute/retire un favori. L'enregistrement doit être visible de l'utilisateur (RLS). */
export async function toggleFavoriteAction(kind: string, id: string): Promise<ActionState> {
  try {
    const k = z.enum(FAVORITE_KINDS).parse(kind), target = z.uuid().parse(id);
    const on = await dbAsCurrentUser(async (tx, u) => {
      const del = await tx`DELETE FROM favorites WHERE user_id = ${u.userId} AND kind = ${k} AND target_id = ${target} RETURNING 1`;
      if (del.length) return false;
      if (!(await tx`SELECT 1 FROM ${tx(TABLE[k])} WHERE id = ${target}`).length) throw Object.assign(new Error("introuvable"), { code: "42501" });
      await tx`INSERT INTO favorites (tenant_id, user_id, kind, target_id) VALUES (${u.tenantId}, ${u.userId}, ${k}, ${target}) ON CONFLICT DO NOTHING`;
      return true;
    });
    revalidatePath("/today");
    return { ok: true, data: { on: String(on) } };
  } catch (e) { return e instanceof z.ZodError ? { error: "errors.validation" } : mapError(e); }
}

const viewSchema = z.object({ list_key: z.string().regex(/^[a-z0-9.-]{1,60}$/), name: z.string().trim().min(1).max(80), query: z.string().max(4000) });

export async function saveViewAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const v = viewSchema.parse(Object.fromEntries(form));
    const query = normalizeViewQuery(v.query);
    if (!query) return { error: "views.empty" };
    await dbAsCurrentUser((tx, u) => tx`INSERT INTO saved_views (tenant_id, user_id, list_key, name, query) VALUES (${u.tenantId}, ${u.userId}, ${v.list_key}, ${v.name}, ${query})
      ON CONFLICT (tenant_id, user_id, list_key, name) DO UPDATE SET query = EXCLUDED.query`);
    return { ok: true };
  } catch (e) { return e instanceof z.ZodError ? { error: "errors.validation" } : mapError(e); }
}

export async function deleteViewAction(id: string): Promise<ActionState> {
  try {
    await dbAsCurrentUser((tx) => tx`DELETE FROM saved_views WHERE id = ${z.uuid().parse(id)}`);
    return { ok: true };
  } catch (e) { return e instanceof z.ZodError ? { error: "errors.validation" } : mapError(e); }
}
