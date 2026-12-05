import { NextResponse } from "next/server";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";

/** Cible des étiquettes QR : résout le code interne vers la fiche (sous RLS ; connexion requise). */
export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const user = await getCurrentUser();
  const origin = new URL(req.url).origin;
  if (!user) return NextResponse.redirect(new URL("/login", origin));
  const c = decodeURIComponent(code).toUpperCase();
  if (!/^[A-Z0-9._/-]{1,40}$/.test(c) || !can(user.role, "biomedical.view")) return new Response("Not found", { status: 404 });
  const [eq] = await dbAsCurrentUser((tx) => tx`SELECT id FROM equipment WHERE code = ${c}`);
  if (!eq) return new Response("Not found", { status: 404 });
  return NextResponse.redirect(new URL(`/biomedical/equipment/${eq.id}`, origin));
}
