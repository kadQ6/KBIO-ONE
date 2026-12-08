import { SettingsTabs } from "@/components/settings/settings-tabs";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/feedback";
import { can } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { notFound } from "next/navigation";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const u = await requireUser();
  if (!can(u.role, "settings.manage") && !can(u.role, "entities.manage")) notFound();
  const t = await getTranslations("settings");
  const tabs = [
    { href: "/settings", label: t("dashboardTab"), show: true },
    { href: "/settings/entities", label: t("entities"), show: can(u.role, "entities.manage") },
    { href: "/settings/members", label: t("members"), show: can(u.role, "members.manage") },
    { href: "/settings/audit", label: t("audit"), show: can(u.role, "audit.view") },
    { href: "/settings/ai", label: t("ai"), show: can(u.role, "settings.manage") },
  ].filter((x) => x.show);
  return (
    <>
      <PageHeader title={t("title")} />
      <SettingsTabs label={t("title")} tabs={tabs.map(({ href, label }) => ({ href, label }))} />
      {children}
    </>
  );
}
