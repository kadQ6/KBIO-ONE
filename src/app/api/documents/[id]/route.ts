import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { withUser } from "@/lib/db";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

/** Téléchargement d'un original : accès vérifié par RLS ; 404 sinon (n'en révèle pas l'existence). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await getCurrentUser();
  const { id } = await params;
  if (!u || !/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse(null, { status: 404 });
  const [doc] = await withUser({ userId: u.userId, tenantId: u.tenantId }, (tx) => tx`SELECT filename, mime_type, storage_key FROM documents WHERE id = ${id}`);
  if (!doc) return new NextResponse(null, { status: 404 });
  const bytes = await storage().get(doc.storage_key);
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "Content-Type": doc.mime_type,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
