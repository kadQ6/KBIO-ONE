import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { DisconnectMailButton, MailConnectionForm, SyncMailButton } from "@/components/inbox/inbox-client";
import { DataTable } from "@/components/list/data-table";
import { StatusBadge } from "@/components/status-badges";
import { Alert, Card, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { HOSTINGER_DEFAULTS } from "@/lib/connectors/mail";
import { secretKey } from "@/lib/crypto";
import { withSystem } from "@/lib/db";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("mailConnection");
export const dynamic = "force-dynamic";

export default async function MailConnectionPage() {
  const user = await requirePage("inbox.use");
  const t = await getTranslations();
  const fmt = await getFormatter();
  const dt = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium", timeStyle: "short" }) : "—");
  const { conn, jobs } = await dbAsCurrentUser(async (tx, u) => {
    const [conn] = await tx`SELECT * FROM connections WHERE provider = 'mail' AND user_id = ${u.userId}`;
    const jobs = conn ? await tx`SELECT * FROM sync_jobs WHERE connection_id = ${conn.id} ORDER BY started_at DESC LIMIT 20` : [];
    return { conn, jobs };
  });
  // Présence du secret seulement (jamais sa valeur)
  const hasSecret = conn ? (await withSystem((tx) => tx`SELECT 1 FROM connection_secrets WHERE connection_id = ${conn.id}`, "connector")).length > 0 : false;
  const initial = { ...HOSTINGER_DEFAULTS, from_address: user.email, username: user.email, ...((conn?.config as Record<string, unknown>) ?? {}) };
  const active = conn && conn.status !== "deconnecte" && hasSecret;

  return (
    <>
      <PageHeader title={t("inbox.mail.pageTitle")} description={t("inbox.mail.pageHint")} />
      <p className="mb-4 text-sm"><Link href="/inbox" className="text-accent hover:underline">← {t("inbox.title")}</Link></p>
      {!secretKey() && <Alert tone="danger" className="mb-4">{t("inbox.err.noKey")}</Alert>}
      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="space-y-4 xl:col-span-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">{t("inbox.mail.title")}</h2>
            {conn ? <StatusBadge kind="connectionStatus" value={String(conn.status)} /> : null}
            {active && conn.status === "connecte" && <SyncMailButton />}
            {conn && conn.status !== "deconnecte" && <DisconnectMailButton id={String(conn.id)} />}
          </div>
          {conn && (
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="text-muted">{t("inbox.mail.lastSuccess")}</dt><dd>{dt(conn.last_success_at)}</dd>
              <dt className="text-muted">{t("inbox.mail.lastSyncLabel")}</dt><dd>{dt(conn.last_sync_at)}</dd>
              {conn.last_error && <><dt className="text-muted">{t("inbox.mail.lastErrorLabel")}</dt>
                <dd className="text-danger"><span className="block">{dt(conn.last_error_at)}</span><span className="font-mono text-xs">{String(conn.last_error)}</span></dd></>}
            </dl>
          )}
          {conn?.status === "deconnecte" && <Alert tone="info">{t("inbox.mail.disconnectedHint")}</Alert>}
          <MailConnectionForm initial={initial} hasSecret={hasSecret} />
        </Card>
        <div className="space-y-4 xl:col-span-2">
          <Card className="space-y-2 text-sm">
            <h2 className="font-semibold">{t("inbox.mail.jobs")}</h2>
            {jobs.length === 0 ? <p className="text-muted">—</p> : (
              <DataTable rows={jobs} rowKey={(r) => String(r.id)} columns={[
                { key: "d", header: t("inbox.mail.jobDate"), className: "whitespace-nowrap text-xs", render: (r) => dt(r.started_at) },
                { key: "k", header: t("inbox.mail.jobKind"), render: (r) => <>{t(`enums.syncKind.${r.kind}`)}{r.trigger === "planifie" ? <span className="block text-xs text-muted">{t("inbox.mail.scheduled")}</span> : null}</> },
                { key: "s", header: t("fields.status"), render: (r) => <><StatusBadge kind="syncStatus" value={String(r.status)} />
                  {Number(r.attempts) > 1 ? <span className="block text-xs text-muted">{t("inbox.mail.attempts", { n: Number(r.attempts) })}</span> : null}
                  {r.kind === "fetch" && r.status === "reussi" ? <span className="block text-xs text-muted">{t("inbox.mail.jobStats", {
                    created: Number((r.stats as Record<string, number>).created ?? 0), duplicates: Number((r.stats as Record<string, number>).duplicates ?? 0), skipped: Number((r.stats as Record<string, number>).skipped ?? 0) })}</span> : null}
                  {r.error ? <span className="block break-all font-mono text-xs text-danger">{String(r.error)}</span> : null}</> },
              ]} />
            )}
          </Card>
          <Card className="space-y-2 text-sm">
            <h2 className="font-semibold">{t("inbox.integrations.title")}</h2>
            <ul className="space-y-2">
              {(["drive", "asana", "calendar"] as const).map((k) => (
                <li key={k}><span className="font-medium">{t(`enums.linkProvider.${k}`)}</span>
                  <span className="block text-xs text-muted">{t("inbox.integrations.linksOnly")}</span></li>
              ))}
            </ul>
            <p className="text-xs text-muted">{t("inbox.integrations.hint")}</p>
          </Card>
        </div>
      </div>
    </>
  );
}
