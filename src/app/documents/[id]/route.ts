import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { getObject } from "@/lib/storage";

/** Téléchargement d'un original (accès contrôlé par RLS sur `documents`). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const [doc] = await dbAsCurrentUser((tx) => tx`SELECT filename, mime_type, storage_key FROM documents WHERE id = ${id}`);
  if (!doc) return new Response("Not found", { status: 404 });
  const buf = await getObject(String(doc.storage_key));
  const name = String(doc.filename).replace(/[^\w.\- ]/g, "_");
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": String(doc.mime_type),
      "Content-Disposition": `attachment; filename="${name}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
