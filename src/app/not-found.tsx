import Link from "next/link";
import { getTranslations } from "next-intl/server";

export default async function NotFound() {
  const t = await getTranslations("errors");
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-4xl font-semibold text-muted">404</p>
      <p>{t("notFound")}</p>
      <Link href="/today" className="text-accent underline">{t("backHome")}</Link>
    </div>
  );
}
