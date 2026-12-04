"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { LOCALE_COOKIE, isLocale } from "@/i18n/config";
import { destroySession, getCurrentUser, switchTenant } from "@/lib/auth/session";
import { withUser } from "@/lib/db";

const YEAR = 365 * 24 * 3600;

export async function setLocaleAction(locale: string): Promise<void> {
  if (!isLocale(locale)) return;
  (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: YEAR, sameSite: "lax" });
  const u = await getCurrentUser();
  if (u) await withUser({ userId: u.userId, tenantId: u.tenantId }, (tx) => tx`UPDATE users SET locale = ${locale} WHERE id = ${u.userId}`);
  revalidatePath("/", "layout");
}

export async function setThemeAction(theme: string): Promise<void> {
  if (!["light", "dark", "system"].includes(theme)) return;
  (await cookies()).set("kbio_theme", theme, { path: "/", maxAge: YEAR, sameSite: "lax" });
  revalidatePath("/", "layout");
}

export async function switchTenantAction(tenantId: string): Promise<void> {
  await switchTenant(tenantId);
  redirect("/today");
}

export async function logoutAction(): Promise<void> {
  await destroySession();
  redirect("/login");
}
