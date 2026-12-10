import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { CitedText, ReportButtons, SourceList } from "@/components/ai/ai-client";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/feedback";
import { aiStatus } from "@/lib/ai/client";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { reportSources, sourceHref, type ReportContent } from "@/lib/reporting/report";
import { titled } from "@/i18n/metadata";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ReportDashboard } from "./report-dashboard";

const ENUM: Record<string, string> = { decisions: "activityKind", journal: "activityKind", overdue: "actionStatus", done: "actionStatus", reservations: "reservationStatus", milestones: "milestoneStatus" };

export const generateMetadata = titled("report");
export const dynamic = "force-dynamic";

export default async function ReportPage({ params }: { params: Promise<{ id: string; reportId: string }> }) {
  await requirePage("projects.view");
  const { id, reportId } = await params;
  if (![id, reportId].every((x) => /^[0-9a-f-]{36}$/i.test(x))) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: string | null) => (v ? fmt.dateTime(new Date(v), { dateStyle: "medium" }) : t("ai.noDate"));
  const data = await dbAsCurrentUser(async (tx) => {
    const [r] = await tx`SELECT r.*, app.project_write_ok(r.tenant_id, r.project_id) AS can_write, u.full_name AS validated_name, a.model AS ai_model, a.created_at AS ai_at
      FROM project_reports r LEFT JOIN users u ON u.id = r.validated_by LEFT JOIN ai_runs a ON a.id = r.ai_run_id WHERE r.id = ${reportId} AND r.project_id = ${id}`;
    return r ? { r, st: await aiStatus(tx) } : null;
  });
  if (!data) notFound();
  const { r, st } = data;
  const c = r.content as ReportContent;
  const sources = reportSources(c);
  const draft = r.status === "brouillon";
  const F = c.figures;
  const figures: [string, number, boolean][] = [
    ["journal", F.journal, false], ["decisions", F.decisions, false], ["actionsOpen", F.actionsOpen, false], ["actionsOverdue", F.actionsOverdue, F.actionsOverdue > 0],
    ["actionsDone", F.actionsDone, false], ["actionsNew", F.actionsNew, false], ["risksOpen", F.risksOpen, false], ["risksCritical", F.risksCritical, F.risksCritical > 0],
    ["reservationsBlocking", F.reservationsBlocking, F.reservationsBlocking > 0], ["milestonesLate", F.milestonesLate, F.milestonesLate > 0], ["milestonesNext", F.milestonesNext, false],
  ];
  return (
    <>
      <div id="rapport-entete" className="scroll-mt-20 print:hidden">
        <Breadcrumbs items={[{ label: t("projects.title"), href: "/projects" }, { label: c.project.code, href: `/projects/${id}`, mono: true },
          { label: t("projects.tabs.reporting"), href: `/projects/${id}?tab=reporting` }, { label: `${d(c.period.start)} → ${d(c.period.end)}` }]} />
      </div>
      <PageHeader title={t("reports.title", { code: c.project.code })} description={`${c.project.title} · ${d(c.period.start)} → ${d(c.period.end)}`}
        actions={<ReportButtons id={reportId} projectId={id} canEdit={!!r.can_write} draft={draft} aiAvailable={st.ok} />} />
      <div className="mb-4 flex flex-wrap gap-2 text-xs text-muted">
        <Badge tone={draft ? "neutral" : "ok"}>{t(`reports.status.${r.status}`)}</Badge>
        <span>{t("reports.computedAt", { date: fmt.dateTime(new Date(c.generatedAt), { dateStyle: "medium", timeStyle: "short" }) })}</span>
        {r.validated_at ? <span>{t("reports.validatedBy", { name: String(r.validated_name ?? ""), date: fmt.dateTime(new Date(String(r.validated_at)), { dateStyle: "medium" }) })}</span> : null}
      </div>

      <ReportDashboard projectId={id} c={c} draft={draft} canWrite={!!r.can_write} aiAvailable={st.ok} hasSummary={!!r.ai_summary} />

      <div className="grid gap-4">
        <Card>
          <h2 className="mb-3 text-sm font-semibold">{t("reports.figures")}</h2>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {figures.map(([k, v, alert]) => (
              <div key={k} className="rounded-md border border-border p-2"><dt className="text-xs text-muted">{t(`reports.fig.${k}`)}</dt>
                <dd className={alert ? "text-lg font-semibold text-danger" : "text-lg font-semibold"}>{v}</dd></div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-muted">{t("reports.deterministic")}</p>
        </Card>

        {(r.ai_summary || (draft && st.ok)) && (
          <Card id="synthese-ia" className="scroll-mt-20">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">{t("reports.aiSummary")} <Badge tone="info">{t("ai.generated")}</Badge></h2>
            {r.ai_summary ? <>
              <CitedText text={String(r.ai_summary)} sources={sources} />
              <p className="mt-2 text-xs text-muted">{t("reports.aiMeta", { model: String(r.ai_model ?? ""), date: r.ai_at ? fmt.dateTime(new Date(String(r.ai_at)), { dateStyle: "short", timeStyle: "short" }) : "" })} {t("ai.verify")}</p>
            </> : <p className="text-sm text-muted">{t("reports.aiNone")}</p>}
          </Card>
        )}

        {c.missing.length > 0 && (
          <Alert tone="warn" className="scroll-mt-20"><p id="donnees-manquantes" className="scroll-mt-20 font-medium">{t("reports.missing")}</p>
            <ul className="mt-1 list-disc pl-5">{c.missing.map((m, i) => <li key={i}>{t(`reports.miss.${m.key}`, { n: "n" in m ? m.n : 0 })}</li>)}</ul></Alert>
        )}

        {c.sections.map((s) => (
          <Card key={s.key}>
            <h2 className="mb-2 text-sm font-semibold">{t(`reports.sec.${s.key}`)} <Badge>{s.items.length}</Badge></h2>
            {s.items.length === 0 ? <p className="text-sm text-muted">{t("reports.none")}</p> : (
              <ul className="space-y-2 text-sm">
                {s.items.map((it) => {
                  const n = sources.findIndex((x) => x.kind === it.ref.kind && x.id === it.ref.id) + 1;
                  return (
                    <li key={it.ref.id} className="border-l-2 border-border pl-3">
                      <p><Link href={sourceHref(it.ref)} className="mr-1 rounded bg-surface-2 px-1 text-xs font-medium text-accent hover:underline">S{n}</Link>
                        <span className="text-xs text-muted">{d(it.ref.date)}</span> · <span className="font-medium">{it.text}</span>
                        {it.status ? <span className="text-xs text-muted"> · {s.key === "risks" ? t("reports.criticity", { n: it.status }) : t(`enums.${ENUM[s.key]}.${it.status}`)}</span> : null}</p>
                      {it.detail ? <p className="whitespace-pre-wrap text-xs text-muted">{it.detail}</p> : null}
                      {it.links?.map((l) => (
                        <p key={l.id} className="text-xs">{t("reports.linkedTo")} <Link href={sourceHref(l)} className="text-accent hover:underline">S{sources.findIndex((x) => x.id === l.id) + 1} · {l.label} ({d(l.date)})</Link></p>
                      ))}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        ))}

        <Card>
          <h2 className="mb-2 text-sm font-semibold">{t("reports.sources")}</h2>
          <SourceList sources={sources} />
        </Card>
      </div>
    </>
  );
}
