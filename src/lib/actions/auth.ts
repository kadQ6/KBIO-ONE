"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { acceptInvitation, authenticate } from "@/lib/auth/login";
import { createSession } from "@/lib/auth/session";
import { CHALLENGE_TTL_MIN, completeChallenge, MFA_COOKIE, startChallenge } from "@/lib/auth/mfa";

export type FormState = { error?: string } | undefined;

const LoginSchema = z.object({ email: z.email().max(320), password: z.string().min(1).max(200) });

async function clientIp(): Promise<string | null> {
  const h = await headers();
  // X-Real-IP est posé par le nginx hôte (non falsifiable) ; à défaut, la DERNIÈRE entrée de X-Forwarded-For (ajoutée par le proxy)
  return h.get("x-real-ip")?.trim() || h.get("x-forwarded-for")?.split(",").at(-1)?.trim() || null;
}

export async function loginAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = LoginSchema.safeParse({ email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: "auth.invalid" };
  const res = await authenticate(parsed.data.email, parsed.data.password, await clientIp());
  if (!res.ok) return { error: res.error === "locked" ? "auth.locked" : "auth.invalid" };
  if (res.mfa) {
    // Second facteur : défi à usage unique, la session n'est créée qu'après le code
    const token = await startChallenge(res.userId, res.tenantId);
    (await cookies()).set(MFA_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/login", maxAge: CHALLENGE_TTL_MIN * 60 });
    redirect("/login/mfa");
  }
  await createSession(res.userId, res.tenantId);
  redirect("/today");
}

export async function mfaLoginAction(_prev: FormState, form: FormData): Promise<FormState> {
  const store = await cookies();
  const token = store.get(MFA_COOKIE)?.value;
  const code = z.string().trim().min(6).max(20).safeParse(form.get("code"));
  if (!token) return { error: "auth.mfa.expired" };
  if (!code.success) return { error: "auth.mfa.invalid" };
  const res = await completeChallenge(token, code.data, await clientIp());
  if (!res.ok) {
    if (res.error === "expired") store.delete({ name: MFA_COOKIE, path: "/login" });
    return { error: res.error === "expired" ? "auth.mfa.expired" : "auth.mfa.invalid" };
  }
  store.delete({ name: MFA_COOKIE, path: "/login" });
  await createSession(res.userId, res.tenantId);
  redirect("/today");
}

const AcceptSchema = z.object({
  token: z.string().min(20).max(100),
  fullName: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(200),
});

export async function acceptInvitationAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = AcceptSchema.safeParse({ token: form.get("token"), fullName: form.get("fullName") || "—", password: form.get("password") });
  if (!parsed.success) return { error: "errors.validation" };
  const res = await acceptInvitation(parsed.data.token, parsed.data.fullName, parsed.data.password, await clientIp());
  if (!res.ok) return { error: `errors.${res.error}` };
  if (res.mfa) {
    // Compte protégé : l'adhésion et la session n'interviennent qu'après le second facteur
    const challenge = await startChallenge(res.userId, res.tenantId, res.invitationId);
    (await cookies()).set(MFA_COOKIE, challenge, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/login", maxAge: CHALLENGE_TTL_MIN * 60 });
    redirect("/login/mfa");
  }
  await createSession(res.userId, res.tenantId);
  redirect("/today");
}
