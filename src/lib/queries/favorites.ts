import "server-only";
import type { Tx } from "@/lib/db/context";

export const FAVORITE_KINDS = ["project", "opportunity", "equipment"] as const;
export type FavoriteKind = (typeof FAVORITE_KINDS)[number];

/** Favoris de l'utilisateur courant, joints sous RLS : un enregistrement devenu inaccessible ou archivé disparaît. */
export async function loadFavorites(tx: Tx) {
  return tx<{ kind: FavoriteKind; id: string; code: string; title: string; href: string }[]>`
    SELECT f.kind, x.id, x.code, x.title, x.href FROM favorites f
    JOIN LATERAL (
      SELECT p.id, p.code, p.title, '/projects/' || p.id AS href FROM projects p WHERE f.kind = 'project' AND p.id = f.target_id AND p.archived_at IS NULL
      UNION ALL
      SELECT o.id, '', o.title, '/business/opportunities/' || o.id FROM opportunities o WHERE f.kind = 'opportunity' AND o.id = f.target_id AND o.archived_at IS NULL
      UNION ALL
      SELECT e.id, e.code, e.designation, '/biomedical/equipment/' || e.id FROM equipment e WHERE f.kind = 'equipment' AND e.id = f.target_id AND e.archived_at IS NULL
    ) x ON true
    WHERE f.user_id = app.current_user_id()
    ORDER BY f.created_at DESC LIMIT 30`;
}

export async function isFavorite(tx: Tx, kind: FavoriteKind, id: string): Promise<boolean> {
  return (await tx`SELECT 1 FROM favorites WHERE user_id = app.current_user_id() AND kind = ${kind} AND target_id = ${id}`).length > 0;
}

export async function loadSavedViews(tx: Tx, listKey: string) {
  return tx<{ id: string; name: string; query: string }[]>`
    SELECT id, name, query FROM saved_views WHERE user_id = app.current_user_id() AND list_key = ${listKey} ORDER BY name`;
}
