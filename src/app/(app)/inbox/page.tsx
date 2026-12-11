import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { CaptureForm, SendDraftButtons, SyncMailButton } from "@/components/inbox/inbox-client";
import { DataTable } from "@/components/list/data-table";
import { FilterBar } from "@/components/list/filter-bar";
import { PAGE_SIZE, Pagination, pageParam } from "@/components/list/pagination";
import { StatusBadge } from "@/components/status-badges";
import { Alert, Badge, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { toPrefixQuery } from "@/lib/queries/search";
import { ViewTabs } from "@/components/ui/view-tabs";
import { InboxDashboard } from "./dashboard";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("inbox");
export const dynamic = "force-dynamic";
type SP = { view?: string; q?: string; page?: string; capture?: string };
const VIEWS = ["tableau", "a_traiter", "rattache", "traite", "ignore", "brouillons"] as const;

export default async function InboxPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requirePage("inbox.use");
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const view = (VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as (typeof VIEWS)[number]) : sp.q ? "a_traiter" : "tableau";
  const page = pageParam(sp.page);
  const tsq = sp.q ? toPrefixQuery(sp.q) : null;
  const dt = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium", timeStyle: "short" }) : "—");

  const data = await dbAsCurrentUser(async (tx, u) => {
    const [conn] = await tx`SELECT id, status, last_sync_at, last_success_at, last_error, last_error_at FROM connections WHERE provider = 'mail' AND user_id = ${u.userId}`;
    const counts = (await tx`SELECT status, count(*)::int AS n FROM inbox_items WHERE owner_id = ${u.userId} GROUP BY status`).reduce<Record<string, number>>((a, r) => ({ ...a, [String(r.status)]: Number(r.n) }), {});
    if (view === "tableau") return { conn, counts, rows: [] as Record<string, unknown>[] };
    if (view === "brouillons") {
      const rows = await tx`SELECT d.*, p.code AS project_code FROM email_drafts d LEFT JOIN projects p ON p.id = d.project_id
        ORDER BY (d.status IN ('brouillon','echec')) DESC, d.updated_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
      return { conn, counts, rows };
    }
    const rows = await tx`SELECT i.id, i.source, i.subject, i.sender, i.received_at, i.status, i.suggestion->>'confidence' AS confidence, p.code AS project_code,
        (SELECT count(*)::int FROM inbox_attachments a WHERE a.inbox_item_id = i.id AND NOT a.is_original) AS n_att
      FROM inbox_items i LEFT JOIN projects p ON p.id = i.project_id
      WHERE i.owner_id = ${u.userId} AND i.status = ${view} AND ${tsq ? tx`i.search @@ to_tsquery('simple', ${tsq})` : tx`true`}
      ORDER BY i.received_at DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`;
    return { conn, counts, rows };
  });
  const list = data.rows.slice(0, PAGE_SIZE);
  const c = data.conn;
  const connected = c && c.status !== "deconnecte";
  const recentError = c?.last_error && (!c.last_success_at || new Date(String(c.last_error_at)) > new Date(String(c.last_success_at)));

  return (
    <>
      <PageHeader title={t("inbox.title")} description={t("inbox.subtitle")} actions={<div className="flex flex-wrap items-center gap-2"><CaptureForm defaultOpen={sp.capture === "1"} /></div>} />
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
        <span className="font-medium">{t("inbox.mail.title")}</span>
        {c ? <StatusBadge kind="connectionStatus" value={String(c.status)} /> : <Badge>{t("inbox.mail.none")}</Badge>}
        {c?.last_sync_at ? <span className="text-xs text-muted">{t("inbox.mail.lastSync", { date: dt(c.last_sync_at) })}</span> : null}
        {connected && c.status !== "erreur" && <SyncMailButton />}
        <Link href="/inbox/connection" className="ml-auto text-xs text-accent hover:underline">{c ? t("inbox.mail.manage") : t("inbox.mail.connect")}</Link>
      </div>
      {recentError && <Alert tone={c.status === "erreur" ? "danger" : "warn"} className="mb-4">{t("inbox.mail.lastError", { date: dt(c.last_error_at) })} <span className="font-mono text-xs">{String(c.last_error)}</span></Alert>}

      <ViewTabs label={t("inbox.title")} current={view} tabs={VIEWS.map((v) => ({ key: v, href: `/inbox?view=${v}`,
        label: `${t(`inbox.views.${v}`)}${v !== "brouillons" && v !== "tableau" && data.counts[v] ? ` (${data.counts[v]})` : ""}` }))} />

      {view === "tableau" ? <InboxDashboard conn={c as never} connInError={!!recentError} /> : view === "brouillons" ? (
        list.length === 0 ? <EmptyState title={t("inbox.draft.empty")} /> : (
          <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
            { key: "s", header: t("inbox.draft.subject"), render: (r) => <><span className="font-medium">{String(r.subject)}</span>
              <span className="block text-xs text-muted">{(r.to_addrs as string[]).join(", ")}{r.project_code ? ` · ${r.project_code}` : ""}</span>
              {r.error ? <span className="block text-xs text-danger">{String(r.error)}</span> : null}</> },
            { key: "st", header: t("fields.status"), render: (r) => <><StatusBadge kind="draftStatus" value={String(r.status)} />
              {r.sent_at ? <span className="block text-xs text-muted">{dt(r.sent_at)}</span> : null}</> },
            { key: "x", header: "", className: "text-right", render: (r) => (r.status === "brouillon" || r.status === "echec")
              ? <SendDraftButtons id={String(r.id)} to={(r.to_addrs as string[]).join(", ")} canSend={!!connected && c.status !== "erreur"} /> : null },
          ]} />
        )
      ) : (
        <>
          <FilterBar action="/inbox" q={sp.q} hidden={{ view }} persistKey={`inbox-${view}`} selects={[]} />
          {list.length === 0 ? <EmptyState title={sp.q ? t("resources.emptyFiltered") : t(`inbox.empty.${view}`)} /> : (
            <DataTable rows={list} rowKey={(r) => String(r.id)} columns={[
              { key: "s", header: t("inbox.item.subject"), render: (r) => (
                <Link href={`/inbox/${r.id}`} className="font-medium hover:underline">{String(r.subject || t("inbox.item.noSubject"))}
                  <span className="block text-xs font-normal text-muted">{t(`enums.inboxSource.${r.source}`)}{r.sender ? ` · ${r.sender}` : ""}{Number(r.n_att) ? ` · ${t("inbox.item.nAtt", { n: Number(r.n_att) })}` : ""}</span>
                </Link>) },
              { key: "d", header: t("inbox.item.received"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => dt(r.received_at) },
              { key: "p", header: view === "rattache" ? t("fields.project_id") : t("inbox.item.suggestion"), render: (r) => view === "rattache"
                ? <span className="font-mono text-xs">{String(r.project_code ?? "—")}</span>
                : <StatusBadge kind="confidence" value={String(r.confidence ?? "aucune")} /> },
            ]} />
          )}
        </>
      )}
      {view !== "tableau" && <Pagination page={page} hasMore={data.rows.length > PAGE_SIZE} params={{ view, q: sp.q }} basePath="/inbox" />}
    </>
  );
}
