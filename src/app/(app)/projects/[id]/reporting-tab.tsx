import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { GenerateReportForm } from "@/components/ai/ai-client";
import { DataTable } from "@/components/list/data-table";
import { Badge, EmptyState } from "@/components/ui/feedback";
import type { Tx } from "@/lib/db";

export async function loadReports(tx: Tx, projectId: string) {
  return tx`SELECT r.id, r.period_start::text, r.period_end::text, r.status, r.created_at, r.validated_at, (r.ai_summary IS NOT NULL) AS has_ai, u.full_name AS author
    FROM project_reports r LEFT JOIN users u ON u.id = r.created_by WHERE r.project_id = ${projectId} ORDER BY r.created_at DESC LIMIT 100`;
}

/** Onglet Reporting : rapports d'avancement calculés et sourcés (instantanés), synthèse IA facultative. */
export async function ReportingTab({ projectId, rows, canEdit }: { projectId: string; rows: Awaited<ReturnType<typeof loadReports>>; canEdit: boolean }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: unknown) => fmt.dateTime(new Date(String(v)), { dateStyle: "medium" });
  const now = new Date();
  const end = now.toISOString().slice(0, 10);
  const start = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  return (
    <div className="space-y-4">
      {canEdit && <div className="rounded-lg border border-border bg-surface p-4"><p className="mb-3 text-sm text-muted">{t("reports.hint")}</p>
        <GenerateReportForm projectId={projectId} start={start} end={end} /></div>}
      {rows.length === 0 ? <EmptyState title={t("reports.empty")} /> : (
        <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
          { key: "p", header: t("reports.period"), render: (r) => <Link href={`/projects/${projectId}/reports/${r.id}`} className="text-accent hover:underline">{d(r.period_start)} → {d(r.period_end)}</Link> },
          { key: "c", header: t("reports.generatedAt"), className: "text-xs", render: (r) => `${fmt.dateTime(new Date(String(r.created_at)), { dateStyle: "short", timeStyle: "short" })} · ${r.author ?? ""}` },
          { key: "s", header: t("fields.status"), render: (r) => <Badge tone={r.status === "valide" ? "ok" : "neutral"}>{t(`reports.status.${r.status}`)}</Badge> },
          { key: "a", header: t("reports.aiSummaryShort"), render: (r) => (r.has_ai ? <Badge tone="info">{t("ai.generated")}</Badge> : "—") },
        ]} />
      )}
    </div>
  );
}
