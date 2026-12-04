import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getCurrentUser } from "@/lib/auth/session";
import { LoginForm } from "./login-form";

export const metadata = { title: "Connexion" };

export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/today");
  const t = await getTranslations("auth");
  return (
    <>
      <h1 className="mb-4 text-xl font-semibold">{t("loginTitle")}</h1>
      <LoginForm />
    </>
  );
}
