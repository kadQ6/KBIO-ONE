import QRCode from "qrcode";
import { redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Alert, Card } from "@/components/ui/feedback";
import { mfaAvailable, mfaStatus } from "@/lib/auth/mfa";
import { getCurrentUser } from "@/lib/auth/session";
import { ReauthForm, SecurityClient } from "./security-client";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("security");

/** Sécurité du compte : activation de la double authentification (TOTP), codes de secours, désactivation. */
export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ required?: string }> }) {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  const t = await getTranslations("auth.mfa");
  const fmt = await getFormatter();
  const st = await mfaStatus(u.userId, u.email);
  const qr = st.pending ? await QRCode.toString(st.pending.uri, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) : null;
  const required = u.mfaRequired && !u.mfaEnabled;
  return (
    <Card className="space-y-4" id="securite">
      <h1 className="text-lg font-semibold">{t("pageTitle")}</h1>
      {required && <Alert tone="warn">{(await searchParams).required ? t("requiredNow") : t("required")}</Alert>}
      {!mfaAvailable() && !st.enabled && <Alert tone="danger">{t("unavailable")}</Alert>}
      <p className="text-sm" data-mfa={st.enabled ? "on" : "off"}>
        {st.enabled ? t("statusOn", { date: fmt.dateTime(new Date(st.enabledAt!), { dateStyle: "medium" }), n: st.recoveryLeft }) : t("statusOff")}
      </p>
      {/* Audit 2026-12 : modifications de la double authentification réservées à une preuve d'identité récente (< 10 min) */}
      {u.recentAuth ? <SecurityClient enabled={st.enabled} pending={st.pending ? { secret: st.pending.secret, qr: qr! } : null} canDisable={!u.mfaRequired} />
        : <ReauthForm />}
    </Card>
  );
}
