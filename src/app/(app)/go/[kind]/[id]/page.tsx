import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { dbAsCurrentUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";
const TAB: Record<string, string> = { activity: "journal", action: "actions", risk: "risques", reservation: "risques", milestone: "planning" };
const TABLE: Record<string, string> = { activity: "activities", action: "actions", risk: "risks", reservation: "reservations", milestone: "milestones" };

/** Ouvre l'enregistrement cité (RLS : introuvable si non autorisé). */
export default async function GoToSource({ params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  if (!TABLE[kind] || !z.uuid().safeParse(id).success) notFound();
  const row = await dbAsCurrentUser(async (tx) => (await tx`SELECT project_id FROM ${tx(TABLE[kind]!)} WHERE id = ${id}`)[0]);
  if (!row?.project_id) notFound();
  redirect(`/projects/${row.project_id}?tab=${TAB[kind]}`);
}
