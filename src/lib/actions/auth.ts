"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { acceptInvitation, authenticate } from "@/lib/auth/login";
import { createSession } from "@/lib/auth/session";

export type FormState = { error?: string } | undefined;

const LoginSchema = z.object({ email: z.email().max(320), password: z.string().min(1).max(200) });

async function clientIp(): Promise<string | null> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip");
}

export async function loginAction(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = LoginSchema.safeParse({ email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: "auth.invalid" };
  const res = await authenticate(parsed.data.email, parsed.data.password, await clientIp());
  if (!res.ok) return { error: res.error === "locked" ? "auth.locked" : "auth.invalid" };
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
  const res = await acceptInvitation(parsed.data.token, parsed.data.fullName, parsed.data.password);
  if (!res.ok) return { error: `errors.${res.error}` };
  await createSession(res.userId, res.tenantId);
  redirect("/today");
}
