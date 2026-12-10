import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { AddEquipmentByCode, BioDelete, EquipmentImport } from "@/components/biomedical/bio-client";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Badge, EmptyState } from "@/components/ui/feedback";
import type { Tx } from "@/lib/db";
import { loadOptions } from "@/lib/queries/options";
import { serverToday } from "@/lib/time/server";

export async function loadTechnique(tx: Tx, projectId: string) {
  const [equipment, interventions, options] = await Promise.all([
    tx`SELECT e.id, e.code, e.designation, e.manufacturer, e.model, e.serial_number, e.status, s.name AS site_name,
        EXISTS (SELECT 1 FROM reservations r WHERE r.equipment_id = e.id AND r.is_blocking AND r.status <> 'levee') AS blocked
      FROM equipment e LEFT JOIN sites s ON s.id = e.site_id
      WHERE e.project_id = ${projectId} AND e.archived_at IS NULL ORDER BY e.code LIMIT 500`,
    tx`SELECT i.id, i.code, i.title, i.types, i.status, i.result, i.started_on, i.authorization_status FROM interventions i
      WHERE i.project_id = ${projectId} AND i.status <> 'annulee' ORDER BY i.started_on DESC LIMIT 200`,
    loadOptions(tx, ["sites", "users", "organizations", "projects"], { projectId }),
  ]);
  return { equipment, interventions, options };
}

export async function TechniqueTab({ projectId, data, canEdit }: { projectId: string; data: Awaited<ReturnType<typeof loadTechnique>>; canEdit: boolean }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  return (
    <div className="space-y-8">
      <p><Link href={`/biomedical/bases/${projectId}`} className="inline-flex rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-surface-2">{t("gmao.open")} →</Link></p>
      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.views.interventions")}</h2>
          {canEdit && <CreateRecordButton kind="intervention" title={t("bio.itv.new")} label={t("bio.itv.new")} size="sm" context={{ project_id: projectId }}
            options={data.options} defaults={{ started_on: (await serverToday()) }} />}
        </div>
        {data.interventions.length === 0 ? <EmptyState title={t("bio.itv.empty")} /> : (
          <DataTable rows={data.interventions} rowKey={(r) => String(r.id)} columns={[
            { key: "t", header: t("fields.title"), render: (r) => <Link href={`/biomedical/interventions/${r.id}`} className="font-medium hover:underline">{String(r.title)}
              <span className="block text-xs font-normal text-muted">{String(r.code)} · {(r.types as string[]).map((x) => t(`enums.interventionType.${x}`)).join(", ")}</span></Link> },
            { key: "d", header: t("fields.started_on"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => d(r.started_on) },
            { key: "s", header: t("fields.status"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="interventionStatus" value={String(r.status)} />
              {r.result ? <StatusBadge kind="interventionResult" value={String(r.result)} /> : null}
              {r.authorization_status !== "non_demandee" ? <StatusBadge kind="authorizationStatus" value={String(r.authorization_status)} /> : null}</span> },
          ]} />
        )}
      </section>
      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.equipment")} ({data.equipment.length})</h2>
          {canEdit && <div className="flex flex-wrap items-center gap-2">
            <AddEquipmentByCode projectId={projectId} />
            <EquipmentImport organizations={data.options.organizations ?? []} sites={data.options.sites ?? []} projects={[]} projectId={projectId} />
          </div>}
        </div>
        {data.equipment.length === 0 ? <p className="text-sm text-muted">{t("bio.equipment.noneInProject")}</p> : (
          <DataTable rows={data.equipment} rowKey={(r) => String(r.id)} columns={[
            { key: "c", header: t("fields.code"), className: "font-mono text-xs", render: (r) => <Link href={`/biomedical/equipment/${r.id}`} className="text-accent hover:underline">{String(r.code)}</Link> },
            { key: "d", header: t("fields.designation"), render: (r) => <>{String(r.designation)}<span className="block text-xs text-muted">{[r.manufacturer, r.model, r.serial_number].filter(Boolean).join(" · ")}</span></> },
            { key: "site", header: t("fields.site_id"), hideOnMobile: true, render: (r) => String(r.site_name ?? "—") },
            { key: "s", header: t("fields.status"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="equipmentStatus" value={String(r.status)} />
              {r.blocked ? <Badge tone="danger">{t("bio.equipment.blocked")}</Badge> : null}</span> },
            { key: "x", header: "", className: "text-right", render: (r) => canEdit ? <BioDelete kind="projectEquipment" id={projectId} extra={String(r.id)} label={t("gmao.parc.detach")} /> : null },
          ]} />
        )}
      </section>
    </div>
  );
}
