import "server-only";
import { notFound } from "next/navigation";
import { can, type Capability } from "./permissions";
import { requireUser, type CurrentUser } from "./session";

/** Garde de page : 404 si la capacité manque (ne révèle pas l'existence de la ressource). */
export async function requirePage(capability: Capability): Promise<CurrentUser> {
  const u = await requireUser();
  if (!can(u.role, capability)) notFound();
  return u;
}
