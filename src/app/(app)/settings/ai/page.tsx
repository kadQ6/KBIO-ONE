import { getFormatter, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { AiSettingsForm } from "@/components/ai/ai-client";
import { DataTable } from "@/components/list/data-table";
import { Alert, Badge, Card } from "@/components/ui/feedback";
import { aiStatus } from "@/lib/ai/client";
import { modelFor } from "@/lib/ai/guard";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, requireUser } from "@/lib/auth/session";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("settingsAi");
export const dynamic = "force-dynamic";

export default async function AiSettingsPage() {
  const u = await requireUser();
  if (!can(u.role, "settings.manage")) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const { st, runs, cost } = await dbAsCurrentUser(async (tx) => ({
    st: await aiStatus(tx),
    runs: await tx`SELECT r.*, u.full_name FROM ai_runs r JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC LIMIT 50`,
    cost: (await tx`SELECT coalesce(sum(cost_usd), 0)::text AS c, count(*)::int AS n FROM ai_runs WHERE created_at >= date_trunc('month', now())`)[0]!,
  }));
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Card className="space-y-4 xl:col-span-2">
        <h2 className="font-semibold">{t("ai.settings.title")}</h2>
        <Alert tone={st.ok ? "ok" : "warn"}>{st.ok ? t("ai.status.ok") : t(`ai.status.${st.reason}`)}</Alert>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted">{t("ai.settings.provider")}</dt><dd>Anthropic Claude</dd>
          <dt className="text-muted">{t("ai.settings.key")}</dt><dd>{!st.ok && st.reason === "no_key" ? <Badge tone="danger">{t("ai.settings.keyMissing")}</Badge> : <Badge tone="ok">{t("ai.settings.keyPresent")}</Badge>}</dd>
          <dt className="text-muted">{t("ai.settings.models")}</dt><dd className="font-mono text-xs">{modelFor("simple")} / {modelFor("complex")}</dd>
          <dt className="text-muted">{t("ai.settings.usage")}</dt><dd>{fmt.number(st.used)} / {fmt.number(st.settings.monthly_token_limit)}</dd>
          <dt className="text-muted">{t("ai.settings.cost")}</dt><dd>{fmt.number(Number(cost.c), { style: "currency", currency: "USD", maximumFractionDigits: 4 })} ({cost.n})</dd>
          {st.settings.consent_at && <><dt className="text-muted">{t("ai.settings.consentAt")}</dt><dd>{fmt.dateTime(new Date(st.settings.consent_at), { dateStyle: "medium", timeStyle: "short" })}</dd></>}
        </dl>
        <AiSettingsForm initial={st.settings} />
        <p className="text-xs text-muted">{t("ai.settings.guardrails")}</p>
      </Card>
      <Card className="space-y-2 xl:col-span-3">
        <h2 className="font-semibold">{t("ai.settings.runs")}</h2>
        {runs.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <DataTable rows={runs} rowKey={(r) => String(r.id)} columns={[
            { key: "d", header: t("inbox.mail.jobDate"), className: "whitespace-nowrap text-xs", render: (r) => fmt.dateTime(new Date(String(r.created_at)), { dateStyle: "short", timeStyle: "short" }) },
            { key: "u", header: t("ai.settings.user"), render: (r) => String(r.full_name) },
            { key: "p", header: t("ai.settings.purpose"), render: (r) => t(`ai.purpose.${r.purpose}`) },
            { key: "m", header: t("ai.settings.model"), className: "font-mono text-xs", render: (r) => String(r.model) },
            { key: "s", header: t("fields.status"), render: (r) => <><Badge tone={r.status === "ok" ? "ok" : r.status === "bloque" ? "warn" : "danger"}>{t(`ai.runStatus.${r.status}`)}</Badge>
              {r.error ? <span className="block font-mono text-xs text-danger">{String(r.error)}</span> : null}</> },
            { key: "k", header: t("ai.settings.tokens"), className: "text-right text-xs", render: (r) => `${fmt.number(Number(r.input_tokens))} / ${fmt.number(Number(r.output_tokens))}${Number(r.cache_read_tokens) ? ` (${t("ai.settings.cached", { n: fmt.number(Number(r.cache_read_tokens)) })})` : ""}` },
          ]} />
        )}
      </Card>
    </div>
  );
}
