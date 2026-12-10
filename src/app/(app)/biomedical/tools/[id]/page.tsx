import Link from "next/link";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { GmaoDelete } from "@/components/gmao/gmao-client";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { addMonths, toolValidity } from "@/lib/domain/gmao";
import { loadOptions } from "@/lib/queries/options";
import { loadTool } from "@/lib/queries/gmao";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";
import { ToolDashboard } from "./tool-dashboard";

export const generateMetadata = titled("tool");

/** Instrument (ECME ou outil) : état, étalonnages tracés, interventions où il a servi. */
export default async function ToolPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("biomedical.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const data = await dbAsCurrentUser(async (tx) => {
    const r = await loadTool(tx, id);
    return r ? { ...r, options: await loadOptions(tx, ["projects"]) } : null;
  });
  if (!data) notFound();
  const { tool, calibrations, uses } = data;
  const edit = can(user.role, "biomedical.edit") && !!tool.write;
  const today = await serverToday();
  const validity = toolValidity({ kind: String(tool.kind), status: String(tool.status), calibration_due_on: (tool.due as string | null) ?? null }, today);
  const back = tool.project_id ? `/biomedical/bases/${tool.project_id}?tab=referentiels` : "/biomedical";

  return (
    <>
      <Breadcrumbs items={[{ label: t("bio.title"), href: "/biomedical" }, ...(tool.project_code ? [{ label: `${t("gmao.title")} — ${String(tool.project_code)}`, href: back }] : []), { label: String(tool.code), mono: true }]} />
      <PageHeader title={`${tool.code} — ${tool.designation}`}
        description={<span className="inline-flex flex-wrap items-center gap-2"><StatusBadge kind="toolStatus" value={String(tool.status)} /><StatusBadge kind="toolValidity" value={validity} />
          <span>{[t(`enums.toolKind.${tool.kind}`), tool.manufacturer, tool.model, tool.serial_number, tool.project_id ? null : t("gmao.ref.shared")].filter(Boolean).join(" · ")}</span></span>}
        actions={edit ? <EditRecordTrigger kind="tool" title={String(tool.code)} initial={tool} options={data.options}
          className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger> : null} />

      <ToolDashboard tool={tool} calibrations={calibrations} uses={uses} validity={validity} today={today} edit={edit} />

      <section id="etalonnages" className="mb-6 scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("gmao.ref.calibrations")}</h2>
          {edit && <CreateRecordButton kind="toolCalibration" title={t("gmao.ref.newCalibration")} label={t("gmao.ref.newCalibration")} size="sm" variant="outline"
            context={{ tool_id: id }} defaults={{ calibrated_on: today, due_on: addMonths(today, Number(tool.calibration_months ?? 12)) }} />}
        </div>
        {calibrations.length === 0 ? <p className="text-sm text-muted">{t("gmao.ref.noCalibration")}</p> : (
          <DataTable rows={calibrations} rowKey={(r) => String(r.id)} columns={[
            { key: "d", header: t("fields.calibrated_on"), className: "whitespace-nowrap", render: (r) => d(r.calibrated_on) },
            { key: "e", header: t("fields.due_on"), className: "whitespace-nowrap", render: (r) => d(r.due_on) },
            { key: "c", header: t("fields.certificate_ref"), render: (r) => <>{String(r.certificate_ref)}<span className="block text-xs text-muted">{[r.provider, r.author].filter(Boolean).join(" · ")}</span></> },
            { key: "r", header: t("fields.result"), render: (r) => <StatusBadge kind="calibrationResult" value={String(r.result)} /> },
            ...(edit ? [{ key: "x", header: "", className: "text-right", render: (r: Record<string, unknown>) => <GmaoDelete kind="calibration" id={String(r.id)} /> }] : []),
          ]} />
        )}
      </section>

      <section id="utilisations" className="scroll-mt-20">
        <h2 className="mb-2 text-sm font-semibold">{t("gmao.ref.uses")}</h2>
        {uses.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <DataTable rows={uses} rowKey={(r) => String(r.id)} columns={[
            { key: "i", header: t("fields.title"), render: (r) => <Link href={`/biomedical/interventions/${r.id}`} className="text-accent hover:underline">{String(r.title)}
              <span className="block text-xs text-muted">{String(r.code)} · {String(r.project_code)}</span></Link> },
            { key: "d", header: t("fields.started_on"), className: "whitespace-nowrap", render: (r) => d(r.started_on) },
            { key: "v", header: t("gmao.ref.validAtUse"), className: "whitespace-nowrap", render: (r) => d(r.calibration_due_on) },
            { key: "s", header: t("fields.status"), render: (r) => <StatusBadge kind="interventionStatus" value={String(r.status)} /> },
          ]} />
        )}
      </section>
    </>
  );
}
