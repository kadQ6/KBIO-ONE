import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { MFA_COOKIE } from "@/lib/auth/mfa";
import { MfaLoginForm } from "./mfa-form";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("login");

/** Seconde étape de connexion : code de l'application d'authentification ou code de secours. */
export default async function MfaLoginPage() {
  if (!(await cookies()).get(MFA_COOKIE)) redirect("/login");
  const t = await getTranslations("auth.mfa");
  return (
    <>
      <h1 className="mb-2 text-xl font-semibold">{t("title")}</h1>
      <p className="mb-4 text-sm text-muted">{t("prompt")}</p>
      <MfaLoginForm />
    </>
  );
}
