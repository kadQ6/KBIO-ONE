"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminResetMfa, beginEnrollment, confirmEnrollment, disableMfa, mfaAvailable, mfaRequiredAnywhere, regenerateRecovery } from "@/lib/auth/mfa";
import { can } from "@/lib/auth/permissions";
import { getCurrentUser } from "@/lib/auth/session";
import { mapError, type ActionState } from "./result";

const code = z.string().trim().min(6).max(20);

/** Le compte courant (sans exiger la MFA : ces actions servent justement à l'activer). */
async function me() {
  const u = await getCurrentUser();
  if (!u) throw new Error("NO_SESSION");
  return u;
}

export async function beginMfaAction(): Promise<ActionState> {
  try {
    const u = await me();
    if (u.mfaEnabled) return { error: "auth.mfa.already" };
    if (!mfaAvailable()) return { error: "auth.mfa.unavailable" };
    await beginEnrollment(u.userId);
    revalidatePath("/account/security");
    return { ok: true };
  } catch (e) { return mapError(e); }
}

export async function confirmMfaAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const u = await me();
    const c = code.safeParse(form.get("code"));
    if (!c.success) return { error: "auth.mfa.invalid" };
    const codes = await confirmEnrollment(u.userId, u.sessionId, c.data);
    if (!codes) return { error: "auth.mfa.invalid" };
    return { ok: true, data: { codes: codes.join("\n") } };
  } catch (e) { return mapError(e); }
}

export async function disableMfaAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const u = await me();
    if (u.mfaRequired || (await mfaRequiredAnywhere(u.userId))) return { error: "auth.mfa.requiredNoDisable" };
    const c = code.safeParse(form.get("code"));
    if (!c.success || !(await disableMfa(u.userId, c.data))) return { error: "auth.mfa.invalid" };
    revalidatePath("/account/security");
    return { ok: true };
  } catch (e) { return mapError(e); }
}

export async function regenerateRecoveryAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const u = await me();
    const c = code.safeParse(form.get("code"));
    const codes = c.success ? await regenerateRecovery(u.userId, c.data) : null;
    if (!codes) return { error: "auth.mfa.invalid" };
    return { ok: true, data: { codes: codes.join("\n") } };
  } catch (e) { return mapError(e); }
}

/** Administrateur : réinitialise la double authentification d'un membre (appareil perdu) ; ses sessions sont fermées. */
export async function adminResetMfaAction(userId: string): Promise<ActionState> {
  try {
    const u = await me();
    if (!can(u.role, "members.manage") || (u.mfaRequired && !u.mfaEnabled)) return { error: "errors.forbidden" };
    if (userId === u.userId) return { error: "auth.mfa.selfReset" };
    if (!(await adminResetMfa(u.userId, u.tenantId, z.uuid().parse(userId)))) return { error: "errors.forbidden" };
    revalidatePath("/settings/members");
    return { ok: true };
  } catch (e) { return mapError(e); }
}
