import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Assistant } from "@/components/ai/ai-client";
import { Alert, Card, PageHeader } from "@/components/ui/feedback";
import { aiStatus } from "@/lib/ai/client";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { AssistantPanels, AssistantTiles, loadAssistantRuns } from "./dashboard";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("assistant");
export const dynamic = "force-dynamic";

export default async function AssistantPage() {
  const t = await getTranslations();
  const { st, admin } = await dbAsCurrentUser(async (tx, u) => ({ st: await aiStatus(tx), admin: can(u.role, "settings.manage") }));
  const runs = await loadAssistantRuns();
  return (
    <>
      <PageHeader title={t("ai.assistant.title")} description={t("ai.assistant.hint")} />
      <AssistantTiles runs={runs} ok={st.ok} reason={st.ok ? undefined : st.reason} used={st.used} limit={st.settings.monthly_token_limit} />
      {st.ok ? <Card><Assistant /></Card> : (
        <Alert tone="info">{t(`ai.status.${st.reason}`)}{admin && <> <Link href="/settings/ai" className="text-accent hover:underline">{t("ai.status.configure")}</Link></>}</Alert>
      )}
      <AssistantPanels runs={runs} />
    </>
  );
}
