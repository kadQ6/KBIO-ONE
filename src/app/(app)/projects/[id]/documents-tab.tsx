import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { DeleteLinkButton, SendDraftButtons } from "@/components/inbox/inbox-client";
import { CreateRecordButton } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Badge, EmptyState } from "@/components/ui/feedback";
import type { Tx } from "@/lib/db";

/** Onglet Documents : pièces rattachées depuis l'Inbox (originaux + provenance), PV, liens externes, emails préparés. */
export async function loadDocuments(tx: Tx, projectId: string, userId: string) {
  const [items, links, reports, drafts, conn] = await Promise.all([
    tx`SELECT i.id, i.source, i.subject, i.sender, i.received_at, i.processed_at, u.full_name AS processed_name,
        coalesce(json_agg(json_build_object('document_id', a.document_id, 'filename', a.filename, 'is_original', a.is_original) ORDER BY a.is_original DESC, a.filename)
          FILTER (WHERE a.document_id IS NOT NULL), '[]') AS atts
      FROM inbox_items i LEFT JOIN inbox_attachments a ON a.inbox_item_id = i.id LEFT JOIN users u ON u.id = i.processed_by
      WHERE i.project_id = ${projectId} AND i.status = 'rattache' GROUP BY i.id, u.full_name ORDER BY i.received_at DESC LIMIT 200`,
    tx`SELECT l.*, u.full_name AS author FROM external_links l LEFT JOIN users u ON u.id = l.created_by WHERE l.project_id = ${projectId} ORDER BY l.provider, l.title`,
    tx`SELECT r.report_no, r.document_id, r.created_at, i.code, i.id AS intervention_id FROM intervention_reports r JOIN interventions i ON i.id = r.intervention_id
      WHERE i.project_id = ${projectId} ORDER BY r.created_at DESC LIMIT 100`,
    tx`SELECT id, subject, to_addrs, status, sent_at, error FROM email_drafts WHERE project_id = ${projectId} ORDER BY updated_at DESC LIMIT 50`,
    tx`SELECT status FROM connections WHERE provider = 'mail' AND user_id = ${userId}`,
  ]);
  return { items, links, reports: reports as Record<string, unknown>[], drafts, canSend: conn[0]?.status === "connecte" };
}

export async function DocumentsTab({ projectId, data, canEdit, canInbox }: { projectId: string; data: Awaited<ReturnType<typeof loadDocuments>>; canEdit: boolean; canInbox: boolean }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const dt = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  type Att = { document_id: string; filename: string; is_original: boolean };
  return (
    <div className="space-y-8">
      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("inbox.docs.received")} ({data.items.length})</h2>
          {canInbox && <Link href="/inbox?capture=1" className="text-sm text-accent hover:underline">{t("inbox.capture.button")}</Link>}
        </div>
        {data.items.length === 0 ? <EmptyState title={t("inbox.docs.empty")} /> : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface text-sm">
            {data.items.map((i) => (
              <li key={String(i.id)} className="space-y-1 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>{t(`enums.inboxSource.${i.source}`)}</Badge>
                  <Link href={`/inbox/${i.id}`} className="font-medium hover:underline">{String(i.subject || t("inbox.item.noSubject"))}</Link>
                </div>
                <p className="text-xs text-muted">{[i.sender, dt(i.received_at), t("inbox.item.processedBy", { name: String(i.processed_name ?? "—"), date: dt(i.processed_at) })].filter(Boolean).join(" · ")}</p>
                <p className="flex flex-wrap gap-2 text-xs">{(i.atts as Att[]).map((a) => (
                  <a key={a.document_id} href={`/documents/${a.document_id}`} className="text-accent hover:underline">{a.filename}{a.is_original ? ` (${t("inbox.item.originalBadge")})` : ""}</a>))}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("inbox.links.title")} ({data.links.length})</h2>
          {canEdit && <CreateRecordButton kind="externalLink" title={t("inbox.links.new")} label={t("inbox.links.new")} size="sm" variant="outline" context={{ project_id: projectId }} />}
        </div>
        <p className="mb-2 text-xs text-muted">{t("inbox.links.hint")}</p>
        {data.links.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <ul className="space-y-1 text-sm">{data.links.map((l) => (
            <li key={String(l.id)} className="flex flex-wrap items-center gap-2">
              <Badge tone="accent">{t(`enums.linkProvider.${l.provider}`)}</Badge>
              <a href={String(l.url)} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{String(l.title)}</a>
              {l.notes ? <span className="text-xs text-muted">{String(l.notes)}</span> : null}
              {canEdit && <DeleteLinkButton id={String(l.id)} />}
            </li>))}</ul>
        )}
      </section>
      {data.reports.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">{t("inbox.docs.reports")}</h2>
          <ul className="space-y-1 text-sm">{data.reports.map((r) => (
            <li key={String(r.document_id)}><a href={`/documents/${r.document_id}`} className="text-accent hover:underline">{t("bio.itv.downloadPv", { n: String(r.report_no) })}</a>
              {" "}<Link href={`/biomedical/interventions/${r.intervention_id}`} className="font-mono text-xs text-muted hover:underline">{String(r.code)}</Link> · {dt(r.created_at)}</li>))}</ul>
        </section>
      )}
      {canInbox && data.drafts.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">{t("inbox.docs.drafts")}</h2>
          <ul className="space-y-2 text-sm">{data.drafts.map((d) => (
            <li key={String(d.id)} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{String(d.subject)}</span><span className="text-xs text-muted">{(d.to_addrs as string[]).join(", ")}</span>
              <StatusBadge kind="draftStatus" value={String(d.status)} />
              {(d.status === "brouillon" || d.status === "echec") && <SendDraftButtons id={String(d.id)} to={(d.to_addrs as string[]).join(", ")} canSend={data.canSend} />}
            </li>))}</ul>
        </section>
      )}
    </div>
  );
}
