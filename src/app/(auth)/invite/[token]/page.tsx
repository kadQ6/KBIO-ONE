import { getTranslations } from "next-intl/server";
import { Alert } from "@/components/ui/feedback";
import { findInvitation } from "@/lib/auth/login";
import { isRole } from "@/lib/auth/permissions";
import { InviteForm } from "./invite-form";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("invite");

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await getTranslations();
  const inv = await findInvitation(token);
  if (!inv) return <Alert tone="danger">{t("auth.inviteInvalid")}</Alert>;
  return (
    <>
      <h1 className="mb-2 text-xl font-semibold">{t("auth.inviteTitle", { tenant: inv.tenantName })}</h1>
      <p className="mb-4 text-sm text-muted">
        {t("auth.inviteIntro", { role: isRole(inv.role) ? t(`roles.${inv.role}`) : inv.role, email: inv.email })}
      </p>
      <InviteForm token={token} userExists={inv.userExists} />
    </>
  );
}
