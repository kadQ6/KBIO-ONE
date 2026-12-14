import Link from "next/link";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { isoDay } from "@/lib/utils";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  AddEquipmentByCode, AddSignature, AuthorizePanel, BioDelete, DocumentUpload, GenerateReport, InterventionStatusButtons, PhotoUpload,
} from "@/components/biomedical/bio-client";
import { ChecklistItemForm, GmaoDelete, ReleaseReservation, StartChecklist } from "@/components/gmao/gmao-client";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { InterventionDashboard } from "@/components/biomedical/intervention-dashboard";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { checklistProgress, labourOf } from "@/lib/domain/gmao";
import { loadIntervention } from "@/lib/queries/biomedical";
import { loadOptions } from "@/lib/queries/options";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("intervention");

export default async function InterventionPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("biomedical.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const dt = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium", timeStyle: "short" }) : "—");

  const data = await dbAsCurrentUser(async (tx) => {
    const det = await loadIntervention(tx, id);
    if (!det) return null;
    const [w] = await tx`SELECT app.project_write_ok(tenant_id, project_id) AS w, app.project_manage_ok(tenant_id, project_id) AS m FROM interventions WHERE id = ${id}`;
    const options = await loadOptions(tx, ["sites", "users", "projects", "parts", "equipment", "technicians", "protocols", "tools"], { projectId: String(det.itv.project_id), interventionId: id });
    const [st] = await tx`SELECT hourly_rate FROM gmao_settings WHERE project_id = ${det.itv.project_id as string}`;
    return { ...det, write: !!w?.w, manage: !!w?.m, options, baseRate: st?.hourly_rate === null || st?.hourly_rate === undefined ? null : Number(st.hourly_rate) };
  });
  if (!data) notFound();
  const { itv } = data;
  const open = itv.status === "brouillon" || itv.status === "terminee";
  const canEdit = can(user.role, "biomedical.edit") && data.write && open;
  const canValidate = can(user.role, "biomedical.validate") && data.manage;
  const blocking = Number(itv.blocking);
  const ictx = { intervention_id: id };

  return (
    <>
      <Breadcrumbs items={[{ label: t("bio.title"), href: "/biomedical" }, { label: t("bio.views.interventions"), href: "/biomedical?view=interventions" }, { label: String(itv.code), mono: true }]} />
      <PageHeader title={String(itv.title)} description={<span className="inline-flex flex-wrap items-center gap-2">
          <StatusBadge kind="interventionStatus" value={String(itv.status)} />
          <span>{String(itv.code)} · <Link href={`/projects/${itv.project_id}?tab=technique`} className="hover:underline">{String(itv.project_code)}</Link>
            {itv.site_name ? ` · ${itv.site_name}` : ""} · {(itv.types as string[]).map((x) => t(`enums.interventionType.${x}`)).join(", ")}</span>
        </span>}
        actions={<div className="flex flex-wrap items-center gap-2">
          {canEdit && <EditRecordTrigger kind="intervention" title={String(itv.title)} initial={itv} context={{ project_id: String(itv.project_id) }} options={data.options}
            className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>}
          {data.write && <InterventionStatusButtons id={id} status={String(itv.status)} canValidate={canValidate} />}
        </div>} />

      {itv.authorization_status === "suspendue" && <Alert tone="danger" className="mb-4">
        {t("bio.itv.suspended", { date: dt(itv.suspended_at), reason: String(itv.suspended_reason ?? "—") })}</Alert>}
      {!open && <Alert tone="info" className="mb-4">{itv.status === "validee" ? t("bio.itv.locked") : t("bio.itv.cancelled")}</Alert>}

      <InterventionDashboard data={data} baseRate={data.baseRate} />

      {/* Trois décisions distinctes : résultat technique, validation qualité, autorisation clinique */}
      <div id="decisions" className="mb-6 grid scroll-mt-20 gap-3 md:grid-cols-3">
        <Card>
          <p className="text-xs text-muted">{t("bio.itv.technical")}</p>
          <p className="mt-1">{itv.result ? <StatusBadge kind="interventionResult" value={String(itv.result)} /> : <span className="text-muted">{t("bio.pv.none")}</span>}</p>
          <p className="mt-1 text-xs text-muted">{[itv.lead_name, itv.co_workers].filter(Boolean).join(", ")} · {d(itv.started_on)}{itv.ended_on && itv.ended_on !== itv.started_on ? ` → ${d(itv.ended_on)}` : ""}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">{t("bio.itv.quality")}</p>
          <p className="mt-1 text-sm">{itv.validated_at ? t("bio.itv.validatedBy", { name: String(itv.validator_name), date: dt(itv.validated_at) }) : <span className="text-muted">{t("bio.pv.notValidated")}</span>}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">{t("bio.itv.clinical")}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <StatusBadge kind="authorizationStatus" value={String(itv.authorization_status)} />
            {blocking > 0 && <Badge tone="danger">{t("bio.itv.blocking", { n: blocking })}</Badge>}
            {itv.status === "validee" && canValidate && <AuthorizePanel id={id} current={String(itv.authorization_status)} signatory={itv.client_signatory as string | null} />}
          </div>
          {itv.authorized_at && <p className="mt-1 text-xs text-muted">{String(itv.authorizer_name)} · {dt(itv.authorized_at)}{itv.client_signatory ? ` · ${itv.client_signatory}` : ""}</p>}
          {itv.authorization_note && <p className="mt-1 text-xs">{String(itv.authorization_note)}</p>}
        </Card>
      </div>

      {(itv.work_done || itv.recommendations) && (
        <Card className="mb-6 space-y-2 text-sm">
          {itv.work_done && <div><p className="text-xs text-muted">{t("fields.work_done")}</p><p className="whitespace-pre-line">{String(itv.work_done)}</p></div>}
          {itv.recommendations && <div><p className="text-xs text-muted">{t("fields.recommendations")}</p><p className="whitespace-pre-line">{String(itv.recommendations)}</p></div>}
        </Card>
      )}

      <section id="equipements" className="mb-6 scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.equipment")}</h2>
          {canEdit && <AddEquipmentByCode interventionId={id} />}
        </div>
        {data.equipment.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <DataTable rows={data.equipment} rowKey={(r) => String(r.id)} columns={[
            { key: "c", header: t("fields.code"), className: "font-mono text-xs", render: (r) => <Link href={`/biomedical/equipment/${r.equipment_id}`} className="text-accent hover:underline">{String(r.code)}</Link> },
            { key: "d", header: t("fields.designation"), render: (r) => <>{String(r.designation)}<span className="block text-xs text-muted">{[r.manufacturer, r.model, r.serial_number].filter(Boolean).join(" · ")}</span></> },
            { key: "x", header: "", className: "text-right", render: (r) => canEdit ? <BioDelete kind="interventionEquipment" id={String(r.id)} /> : null },
          ]} />
        )}
      </section>

      <section className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("gmao.ref.workers")}</h2>
          {canEdit && <CreateRecordButton kind="interventionWorker" title={t("gmao.ref.addWorker")} label={t("gmao.ref.addWorker")} size="sm" variant="outline" context={ictx} options={data.options} />}
        </div>
        {data.workers.length === 0 ? <p className="text-sm text-muted">{t("gmao.ref.noWorker")}</p> : (() => {
          const lab = labourOf({ duration_hours: null, workers: data.workers.map((w) => ({ hours: Number(w.hours), rate: w.hourly_rate === null ? null : Number(w.hourly_rate) })) }, data.baseRate);
          return (
            <>
              <DataTable rows={data.workers} rowKey={(r) => String(r.id)} columns={[
                { key: "n", header: t("fields.full_name"), render: (r) => <>{String(r.full_name)}<span className="block text-xs text-muted">{[r.company, r.notes].filter(Boolean).join(" · ")}</span></> },
                { key: "h", header: t("fields.hours"), className: "text-right whitespace-nowrap", render: (r) => `${fmt.number(Number(r.hours))} h` },
                { key: "x", header: "", className: "text-right", render: (r) => canEdit ? <GmaoDelete kind="worker" id={String(r.id)} /> : null },
              ]} />
              <p className="mt-1 text-xs text-muted">{t("gmao.ref.workersTotal", { h: fmt.number(lab.hours) })}{lab.unpricedHours > 0 ? ` · ${t("gmao.budget.unpriced", { h: fmt.number(lab.unpricedHours) })}` : ""}</p>
            </>
          );
        })()}
      </section>

      <section id="controles" className="mb-6 scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("gmao.ref.checklists")}</h2>
          {canEdit && <StartChecklist interventionId={id} protocols={data.options.protocols ?? []} equipment={data.options.equipment ?? []} />}
        </div>
        {data.checklists.length === 0 ? <p className="text-sm text-muted">{t("gmao.ref.noChecklist")}</p> : data.checklists.map((c) => {
          const items = data.checkItems.filter((i) => i.checklist_id === c.id);
          const pr = checklistProgress(items.map((i) => ({ required: !!i.required, outcome: (i.outcome as string | null) ?? null })));
          return (
            <Card key={String(c.id)} className="mb-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">{String(c.protocol_name)}{c.protocol_revision ? ` (${t("fields.revision")} ${c.protocol_revision})` : ""}
                  {c.equipment_code ? <span className="ml-1 font-mono text-xs text-muted">{String(c.equipment_code)}</span> : null}</p>
                <span className="inline-flex flex-wrap items-center gap-2 text-xs">
                  <Badge tone={pr.missing ? "warn" : "ok"}>{t("gmao.ref.progress", { done: pr.done, total: pr.total })}</Badge>
                  {pr.nok > 0 && <Badge tone="danger">{t("gmao.ref.nok", { n: pr.nok })}</Badge>}
                  {canEdit && <GmaoDelete kind="checklist" id={String(c.id)} />}
                </span>
              </div>
              <ul className="divide-y divide-border text-sm">{items.map((i) => (
                <li key={String(i.id)} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span>{String(i.label)}{i.required ? null : <span className="ml-1 text-xs text-muted">({t("gmao.ref.optional")})</span>}
                    {i.kind === "mesure" && (i.min_value !== null || i.max_value !== null) ? <span className="block text-xs text-muted">
                      {[i.min_value !== null ? `≥ ${fmt.number(Number(i.min_value))}` : null, i.max_value !== null ? `≤ ${fmt.number(Number(i.max_value))}` : null].filter(Boolean).join(" ")} {String(i.unit ?? "")} · {String(i.criterion_source)}</span>
                      : i.unit ? <span className="block text-xs text-muted">{String(i.unit)}</span> : null}</span>
                  <span className="inline-flex flex-wrap items-center gap-2">
                    {i.outcome ? <StatusBadge kind="checkOutcome" value={String(i.outcome)} /> : null}
                    {canEdit ? <ChecklistItemForm item={{ id: String(i.id), kind: String(i.kind), outcome: (i.outcome as string | null) ?? null, value: i.value === null ? null : String(Number(i.value)),
                      comment: (i.comment as string | null) ?? null, hasCriterion: i.min_value !== null || i.max_value !== null }} />
                      : <span className="text-xs text-muted">{[i.value !== null ? `${fmt.number(Number(i.value))} ${i.unit ?? ""}` : null, i.comment].filter(Boolean).join(" · ")}</span>}
                  </span>
                </li>))}</ul>
            </Card>
          );
        })}
      </section>

      <section className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("gmao.ref.toolsUsed")}</h2>
          {canEdit && <CreateRecordButton kind="interventionTool" title={t("gmao.ref.addTool")} label={t("gmao.ref.addTool")} size="sm" variant="outline" context={ictx} options={data.options} />}
        </div>
        {data.tools.length === 0 ? <p className="text-sm text-muted">{t("gmao.ref.noToolUsed")}</p> : (
          <ul className="space-y-1 text-sm">{data.tools.map((x) => (
            <li key={String(x.id)} className="flex flex-wrap items-center gap-2">
              <Link href={`/biomedical/tools/${x.tool_id}`} className="font-mono text-xs text-accent hover:underline">{String(x.code)}</Link> {String(x.designation)}
              <span className="text-xs text-muted">{t(`enums.toolKind.${x.kind}`)}{x.calibration_due_on ? ` · ${t("gmao.ref.validUntil", { date: d(x.calibration_due_on) })}` : ""}</span>
              {canEdit && <GmaoDelete kind="interventionTool" id={String(x.id)} />}
            </li>))}</ul>
        )}
      </section>

      <section className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.measurements")}</h2>
          {canEdit && <CreateRecordButton kind="measurement" title={t("bio.itv.newMeasurement")} label={t("bio.itv.newMeasurement")} size="sm" variant="outline" context={ictx} options={data.options} />}
        </div>
        <p className="mb-2 text-xs text-muted">{t("bio.itv.criterionHint")}</p>
        {data.measurements.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <DataTable rows={data.measurements} rowKey={(r) => String(r.id)} columns={[
            { key: "l", header: t("fields.label"), render: (r) => <>{String(r.label)}{r.equipment_code ? <span className="ml-1 font-mono text-xs text-muted">{String(r.equipment_code)}</span> : null}</> },
            { key: "v", header: t("fields.value"), className: "whitespace-nowrap text-right", render: (r) => `${fmt.number(Number(r.value))} ${r.unit ?? ""}` },
            { key: "c", header: t("bio.pv.criterion"), hideOnMobile: true, render: (r) => r.min_value === null && r.max_value === null ? <span className="text-muted">{t("bio.pv.noCriterion")}</span>
              : <>{[r.min_value !== null ? `≥ ${fmt.number(Number(r.min_value))}` : null, r.max_value !== null ? `≤ ${fmt.number(Number(r.max_value))}` : null].filter(Boolean).join(" ")}
                <span className="block text-xs text-muted">{String(r.criterion_source)}</span></> },
            { key: "ok", header: t("bio.pv.compliance"), render: (r) => r.compliant === null ? "—" : <Badge tone={r.compliant ? "ok" : "danger"}>{r.compliant ? t("bio.pv.ok") : t("bio.pv.ko")}</Badge> },
            { key: "x", header: "", className: "text-right", render: (r) => canEdit ? <BioDelete kind="measurement" id={String(r.id)} /> : null },
          ]} />
        )}
      </section>

      <section id="reserves" className="mb-6 scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.reservations")}</h2>
          {data.write && open && <CreateRecordButton kind="reservation" title={t("bio.itv.newReservation")} label={t("bio.itv.newReservation")} size="sm" variant="outline"
            context={{ project_id: String(itv.project_id), intervention_id: id }} options={data.options} defaults={{ site_id: String(itv.site_id ?? "") }} omit={["lift_evidence"]} />}
        </div>
        {data.reservations.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <ul className="space-y-1 text-sm">{data.reservations.map((r) => (
            <li key={String(r.id)} className="flex flex-wrap items-center gap-2">
              <StatusBadge kind="reservationStatus" value={String(r.status)} />{r.is_blocking ? <Badge tone="danger">{t("bio.pv.blocking")}</Badge> : null}
              <EditRecordTrigger kind="reservation" title={String(r.title)} initial={r} context={{ project_id: String(r.project_id), intervention_id: String(r.intervention_id ?? "") }} options={data.options}>{String(r.title)}</EditRecordTrigger>
              {r.equipment_code ? <span className="font-mono text-xs text-muted">{String(r.equipment_code)}</span> : null}
              {r.status === "levee" ? <span className="text-xs text-muted">✓ {String(r.lifted_by_name ?? "")} — {String(r.lift_evidence ?? "")}</span> : null}
            </li>))}</ul>
        )}
      </section>

      {((itv.types as string[]).includes("formation") || data.attendees.length > 0) && (
        <section className="mb-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t("bio.itv.attendees")}</h2>
            {canEdit && <CreateRecordButton kind="trainingAttendee" title={t("bio.itv.newAttendee")} label={t("bio.itv.newAttendee")} size="sm" variant="outline" context={ictx} />}
          </div>
          {data.attendees.length === 0 ? <p className="text-sm text-muted">—</p> : (
            <ul className="space-y-1 text-sm">{data.attendees.map((a) => <li key={String(a.id)} className="flex items-center gap-2">
              {String(a.full_name)} <span className="text-xs text-muted">{[a.job_title, a.organization].filter(Boolean).join(" · ")}</span>
              {canEdit && <BioDelete kind="attendee" id={String(a.id)} />}</li>)}</ul>
          )}
        </section>
      )}

      <section className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("gmao.resv.title")}</h2>
          {canEdit && <CreateRecordButton kind="partReservation" title={t("gmao.resv.new")} label={t("gmao.resv.new")} size="sm" variant="outline"
            context={ictx} options={data.options} defaults={{ needed_on: isoDay(itv.started_on) }} />}
        </div>
        <p className="mb-2 text-xs text-muted">{t("gmao.resv.hint")}</p>
        {data.partReservations.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <ul className="space-y-1 text-sm">{data.partReservations.map((r) => (
            <li key={String(r.id)} className="flex flex-wrap items-center gap-2">
              <span><span className="font-mono text-xs text-muted">{String(r.reference)}</span> {String(r.designation)}</span>
              <span>{t("gmao.resv.qty", { consumed: fmt.number(Number(r.consumed)), quantity: fmt.number(Number(r.quantity)), unit: String(r.unit ?? "") })}</span>
              <StatusBadge kind="partReservationStatus" value={String(r.status)} />
              {canEdit && r.status === "active" && <ReleaseReservation id={String(r.id)} />}
            </li>))}</ul>
        )}
      </section>

      <section className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.parts")}</h2>
          {canEdit && <CreateRecordButton kind="stockMovement" title={t("bio.itv.consume")} label={t("bio.itv.consume")} size="sm" variant="outline"
            context={{ ...ictx, kind: "sortie" }} options={data.options} defaults={{ moved_on: isoDay(itv.started_on) }} />}
        </div>
        {data.parts.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <ul className="space-y-1 text-sm">{data.parts.map((p, i) => <li key={i}><span className="font-mono text-xs text-muted">{String(p.reference)}</span> {String(p.designation)} × {fmt.number(-Number(p.quantity))} {String(p.unit ?? "")}</li>)}</ul>
        )}
      </section>

      <section className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.photos")}</h2>
          {canEdit && <PhotoUpload interventionId={id} />}
        </div>
        {data.photos.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <div className="flex flex-wrap gap-3">{data.photos.map((p) => (
            <figure key={String(p.id)} className="w-40">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <a href={`/documents/${p.document_id}?inline=1`} target="_blank" rel="noopener noreferrer"><img src={`/documents/${p.document_id}?inline=1`} alt={String(p.caption ?? p.filename)} className="h-28 w-40 rounded border border-border object-cover" /></a>
              <figcaption className="flex items-center justify-between gap-1 text-xs text-muted"><span className="truncate">{String(p.caption ?? "")}</span>{canEdit && <BioDelete kind="photo" id={String(p.id)} />}</figcaption>
            </figure>))}</div>
        )}
      </section>

      <section id="documents" className="mb-6 scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.documents")}</h2>
          {canEdit && <DocumentUpload interventionId={id} />}
        </div>
        {data.documents.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <ul className="space-y-1 text-sm">{data.documents.map((d) => (
            <li key={String(d.id)} className="flex flex-wrap items-center gap-2">
              <a href={`/documents/${d.document_id}?inline=1`} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{String(d.caption || d.filename)}</a>
              {d.caption ? <span className="text-xs text-muted">{String(d.filename)}</span> : null}
              {canEdit && <BioDelete kind="document" id={String(d.id)} />}
            </li>))}</ul>
        )}
      </section>

      <section id="signatures" className="mb-6 scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.signatures")}</h2>
          {canEdit && <AddSignature interventionId={id} />}
        </div>
        {data.signatures.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <div className="flex flex-wrap gap-3">{data.signatures.map((s) => (
            <figure key={String(s.id)} className="w-48 rounded border border-border bg-white p-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={String(s.image_png)} alt={`${t("bio.itv.signatureOf")} ${s.signer_name}`} className="h-16 w-full object-contain" />
              <figcaption className="text-xs text-slate-700">{String(s.signer_name)} · {t(`enums.signerRole.${s.signer_role}`)}<span className="block text-slate-500">{dt(s.signed_at)}</span></figcaption>
            </figure>))}</div>
        )}
      </section>

      <section id="pv" className="mb-6 scroll-mt-20">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("bio.itv.reports")}</h2>
          {data.write && itv.status !== "annulee" && <GenerateReport interventionId={id} />}
        </div>
        {data.reports.length === 0 ? <p className="text-sm text-muted">—</p> : (
          <ul className="space-y-1 text-sm">{data.reports.map((r) => (
            <li key={String(r.report_no)}><a href={`/documents/${r.document_id}`} className="text-accent hover:underline">PV n° {String(r.report_no)}</a>
              <span className="text-xs text-muted"> · {t(`enums.interventionStatus.${r.intervention_status}`)} · {String(r.author ?? "")} · {dt(r.created_at)}</span></li>))}</ul>
        )}
      </section>
    </>
  );
}
