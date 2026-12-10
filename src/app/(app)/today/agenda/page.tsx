import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { AgendaDays } from "@/components/agenda/agenda-card";
import { AgendaTiles } from "@/components/agenda/agenda-dashboard";
import { CalendarConnectionForm, DisconnectCalendarButton, RefreshCalendarButton } from "@/components/agenda/agenda-client";
import { StatusBadge } from "@/components/status-badges";
import { Alert, Card, PageHeader } from "@/components/ui/feedback";
import { dbAsCurrentUser, requireUser } from "@/lib/auth/session";
import { loadAgenda } from "@/lib/connectors/calendar-service";
import { secretKey } from "@/lib/crypto";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("agenda");
export const dynamic = "force-dynamic";

export default async function AgendaPage() {
  const user = await requireUser();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const dt = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium", timeStyle: "short" }) : "—");
  const agenda = await loadAgenda({ userId: user.userId, tenantId: user.tenantId });
  const conn = await dbAsCurrentUser(async (tx, u) => (await tx`SELECT status, config, last_success_at, last_error, last_error_at FROM connections WHERE provider = 'calendar' AND user_id = ${u.userId}`)[0]);
  const connected = !!conn && conn.status !== "deconnecte";
  const label = String((conn?.config as { label?: string } | undefined)?.label ?? t("agenda.defaultLabel"));

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={t("agenda.pageTitle")} description={t("agenda.pageHint")} />
      <p className="mb-4 text-sm"><Link href="/today" className="text-accent hover:underline">← {t("today.title")}</Link></p>
      {!secretKey() && <Alert tone="danger" className="mb-4">{t("agenda.err.noKey")}</Alert>}
      <AgendaTiles agenda={agenda} connStatus={conn ? String(conn.status) : null} lastSuccessAt={conn?.last_success_at ? String(conn.last_success_at) : null} />
      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="space-y-4 xl:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{t("agenda.next14")}</h2>
            {connected && <RefreshCalendarButton />}
          </div>
          {agenda.state === "ok" ? <AgendaDays events={agenda.events} days={8} />
            : agenda.state === "error" ? <Alert tone="danger">{t(`agenda.err.${agenda.kind}`)}</Alert>
            : <p className="text-sm text-muted">{t("agenda.notConnected")}</p>}
        </Card>
        <div className="space-y-4 xl:col-span-2">
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold">{t("agenda.connection")}</h2>
              {conn ? <StatusBadge kind="connectionStatus" value={String(conn.status)} /> : null}
              {connected && <DisconnectCalendarButton />}
            </div>
            {conn && (
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <dt className="text-muted">{t("inbox.mail.lastSuccess")}</dt><dd>{dt(conn.last_success_at)}</dd>
                {conn.last_error && <><dt className="text-muted">{t("inbox.mail.lastErrorLabel")}</dt>
                  <dd className="text-danger"><span className="block">{dt(conn.last_error_at)}</span><span className="break-all font-mono text-xs">{String(conn.last_error)}</span></dd></>}
              </dl>
            )}
            <CalendarConnectionForm label={label} connected={connected} />
          </Card>
          <Card className="space-y-2 text-sm">
            <h2 className="font-semibold">{t("agenda.howTo")}</h2>
            <ol className="list-decimal space-y-1 pl-5 text-muted">
              <li>{t("agenda.step1")}</li><li>{t("agenda.step2")}</li><li>{t("agenda.step3")}</li><li>{t("agenda.step4")}</li>
            </ol>
            <p className="text-xs text-muted">{t("agenda.privacy")}</p>
          </Card>
        </div>
      </div>
    </div>
  );
}
