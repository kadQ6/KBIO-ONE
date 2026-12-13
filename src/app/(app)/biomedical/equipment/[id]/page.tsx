import { FavoriteButton } from "@/components/favorites/favorites-client";
import { isFavorite } from "@/lib/queries/favorites";
import Link from "next/link";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { isoDay } from "@/lib/utils";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import QRCode from "qrcode";
import { BioDelete } from "@/components/biomedical/bio-client";
import { GmaoDelete, ModelDocUpload } from "@/components/gmao/gmao-client";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { EquipmentDashboard } from "@/components/biomedical/equipment-dashboard";
import { Alert, Badge, Card, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { LifecycleCard, loadLifecycle } from "./lifecycle-card";
import type { LifecycleStage } from "@/lib/domain/lifecycle";
import { planState } from "@/lib/domain/biomedical";
import { loadEquipmentModelDocs } from "@/lib/queries/gmao";
import { loadOptions } from "@/lib/queries/options";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("equipment");

export default async function EquipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("biomedical.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const today = await serverToday();
  const canEdit = can(user.role, "biomedical.edit");
  const canPlan = can(user.role, "biomedical.validate");

  const data = await dbAsCurrentUser(async (tx) => {
    // Origine achat (interconnexion 0043) : visible seulement si l'utilisateur voit la commande (RLS des achats)
    const [eq] = await tx`SELECT e.*, o.name AS org_name, s.name AS site_name, l.name AS location_name,
        po.id AS po_id, po.reference AS po_ref, pl.line_no AS po_line_no FROM equipment e
      LEFT JOIN organizations o ON o.id = e.organization_id LEFT JOIN sites s ON s.id = e.site_id LEFT JOIN locations l ON l.id = e.location_id
      LEFT JOIN po_lines pl ON pl.id = e.po_line_id LEFT JOIN purchase_orders po ON po.id = pl.po_id WHERE e.id = ${id}`;
    if (!eq) return null;
    const [history, plans, transfers, reservations, options, accessories, workshop] = await Promise.all([
      tx`SELECT i.id, i.code, i.title, i.types, i.status, i.result, i.started_on, i.authorization_status, i.downtime_hours, ie.result AS eq_result
         FROM intervention_equipment ie JOIN interventions i ON i.id = ie.intervention_id WHERE ie.equipment_id = ${id} ORDER BY i.started_on DESC LIMIT 100`,
      tx`SELECT * FROM maintenance_plans WHERE equipment_id = ${id} ORDER BY active DESC, next_due_on`,
      tx`SELECT t.transferred_at, fp.code AS from_code, tp.code AS to_code, u.full_name AS author FROM equipment_transfers t
          LEFT JOIN projects fp ON fp.id = t.from_project_id LEFT JOIN projects tp ON tp.id = t.to_project_id LEFT JOIN users u ON u.id = t.transferred_by
          WHERE t.equipment_id = ${id} ORDER BY t.transferred_at DESC LIMIT 50`,
      tx`SELECT r.id, r.title, r.is_blocking, r.status, r.project_id, r.lift_evidence FROM reservations r WHERE r.equipment_id = ${id} ORDER BY (r.status <> 'levee') DESC, r.created_at DESC`,
      loadOptions(tx, ["organizations", "sites", "locations", "projects"]),
      tx`SELECT * FROM equipment_accessories WHERE equipment_id = ${id} ORDER BY status = 'retire', designation`,
      tx`SELECT id, code, status, outcome, received_on, released_on, diagnosis, project_id FROM workshop_jobs WHERE equipment_id = ${id} ORDER BY received_on DESC LIMIT 50`,
    ]);
    const lifecycle = await loadLifecycle(tx, id);
    const modelDocs = await loadEquipmentModelDocs(tx, (eq.manufacturer as string | null) ?? null, (eq.model as string | null) ?? null);
    const [base] = eq.project_id ? await tx`SELECT id, code, title FROM projects WHERE id = ${eq.project_id as string}` : [];
    return { eq, history, plans, transfers, base, reservations, options, accessories, workshop, modelDocs, lifecycle };
  });
  if (!data) notFound();
  const fav = await dbAsCurrentUser((tx) => isFavorite(tx, "equipment", id));
  const { eq } = data;
  const url = `${(process.env.APP_URL ?? "").replace(/\/$/, "")}/b/${encodeURIComponent(String(eq.code))}`;
  const qr = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  const blocking = data.reservations.filter((r) => r.is_blocking && r.status !== "levee");
  const src = eq.source as { file?: string; row?: number } | null;
  const warranty = eq.warranty_end ? (isoDay(eq.warranty_end) >= today
    ? t("bio.equipment.underWarranty", { date: d(eq.warranty_end) }) : t("bio.equipment.warrantyExpired")) : null;

  return (
    <>
      <Breadcrumbs items={[{ label: t("bio.title"), href: "/biomedical" }, { label: t("bio.views.parc"), href: "/biomedical?view=parc" }, { label: String(eq.code), mono: true }]} />
      <PageHeader title={String(eq.designation)} description={<span className="inline-flex flex-wrap items-center gap-2">
        <StatusBadge kind="equipmentStatus" value={String(eq.status)} /><StatusBadge kind="criticality" value={String(eq.criticality)} />
        <span>{[eq.manufacturer, eq.model, eq.serial_number ? `SN ${eq.serial_number}` : null].filter(Boolean).join(" · ")}</span></span>}
        actions={<><FavoriteButton kind="equipment" id={id} initial={fav} />{canEdit && <EditRecordTrigger kind="equipment" title={String(eq.designation)} initial={eq} options={data.options}
          className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>}</>} />

      {blocking.length > 0 && <Alert tone="danger" className="mb-4">{t("bio.equipment.blockingOpen", { n: blocking.length })}</Alert>}
      <EquipmentDashboard eq={eq} history={data.history} plans={data.plans} reservations={data.reservations} accessories={data.accessories}
        workshop={data.workshop} today={today} canValidate={canPlan} />
      <LifecycleCard id={id} stage={(eq.lifecycle_stage as LifecycleStage | null) ?? null} status={String(eq.status)} blocked={blocking.length > 0} held={!!eq.clinical_hold_reservation_id} hasSite={!!eq.site_id} data={data.lifecycle} canEdit={canEdit && !eq.archived_at} today={today} />
      <div className="mb-4" />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {([["fields.code", <span key="c" className="font-mono">{String(eq.code)}</span>], ["fields.family", eq.family], ["fields.organization_id", eq.org_name],
              ["fields.site_id", [eq.site_name, eq.location_name].filter(Boolean).join(" — ")], ["fields.commissioned_on", eq.commissioned_on ? d(eq.commissioned_on) : null],
              ["fields.warranty_end", warranty], ["fields.acquisition_value", eq.acquisition_value !== null && eq.acquisition_value !== undefined
                ? <span key="v" data-acquisition={String(eq.acquisition_basis ?? "manuel")}>{eq.acquisition_currency ? fmt.number(Number(eq.acquisition_value), { style: "currency", currency: String(eq.acquisition_currency) }) : fmt.number(Number(eq.acquisition_value))}
                  {eq.acquisition_basis ? <span className="text-xs text-muted"> · {t(`enums.acquisitionBasis.${String(eq.acquisition_basis)}`)}</span> : null}</span> : null],
              ...(eq.po_id ? [["fleet.origin", can(user.role, "purchases.view")
                ? <Link key="o" href={`/purchases/orders/${eq.po_id}#commande-parc`} className="text-accent hover:underline">{t("fleet.originValue", { ref: String(eq.po_ref), line: Number(eq.po_line_no) })}</Link>
                : t("fleet.originValue", { ref: String(eq.po_ref), line: Number(eq.po_line_no) })]] : [])] as [string, unknown][]).map(([k, v]) => (
              <div key={k}><dt className="text-xs text-muted">{t(k)}</dt><dd>{(v as React.ReactNode) || "—"}</dd></div>
            ))}
          </dl>
          {eq.notes ? <p className="mt-3 whitespace-pre-line text-sm">{String(eq.notes)}</p> : null}
          {src?.file && <p className="mt-2 text-xs text-muted">{t("bio.equipment.source", { file: src.file, row: src.row ?? 0 })}</p>}
        </Card>
        <Card>
          <div className="mx-auto w-40 [&_svg]:h-auto [&_svg]:w-full" role="img" aria-label={t("bio.equipment.qr")} dangerouslySetInnerHTML={{ __html: qr }} />
          <p className="mt-1 text-center font-mono text-sm">{String(eq.code)}</p>
          <p className="text-center text-xs text-muted">{t("bio.equipment.qrHint")}</p>
        </Card>
      </div>

      <section className="mt-6">
        <div className="mb-2 flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">{t("bio.equipment.plans")}</h2>
          {canPlan && <CreateRecordButton kind="maintenancePlan" title={t("bio.equipment.newPlan")} label={t("bio.equipment.newPlan")} size="sm" variant="outline"
            context={{ equipment_id: id }} options={data.options} defaults={{ active: "true" }} />}</div>
        {data.plans.length === 0 ? <p className="text-sm text-muted">{t("bio.maintenance.empty")}</p> : (
          <DataTable rows={data.plans} rowKey={(r) => String(r.id)} columns={[
            { key: "l", header: t("fields.label"), render: (r) => canPlan ? <EditRecordTrigger kind="maintenancePlan" title={String(r.label)} initial={r} context={{ equipment_id: id }} options={data.options}>{String(r.label)}</EditRecordTrigger>
              : String(r.label) },
            { key: "p", header: t("fields.periodicity_months"), render: (r) => t("bio.maintenance.every", { n: Number(r.periodicity_months) }) },
            { key: "last", header: t("fields.last_done_on"), hideOnMobile: true, render: (r) => d(r.last_done_on) },
            { key: "next", header: t("fields.next_due_on"), render: (r) => {
              if (!r.active) return <Badge>{t("bio.maintenance.inactive")}</Badge>;
              const st = planState(isoDay(r.next_due_on), today);
              return <span className="inline-flex items-center gap-1">{d(r.next_due_on)} <Badge tone={st === "overdue" ? "danger" : st === "soon" ? "warn" : "ok"}>{t(`bio.maintenance.${st}`)}</Badge></span>;
            } },
          ]} />
        )}
      </section>

      <section className="mt-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-semibold">{t("gmao.docs.heading")}</h2>
          {canEdit && eq.manufacturer ? <ModelDocUpload manufacturer={String(eq.manufacturer)} model={(eq.model as string | null) ?? null} /> : null}</div>
        {!eq.manufacturer ? <p className="text-sm text-muted">{t("gmao.docs.needMaker")}</p>
          : data.modelDocs.length === 0 ? <p className="text-sm text-muted">{t("gmao.docs.missing")}</p> : (
          <ul className="space-y-1 text-sm">{data.modelDocs.map((doc) => (
            <li key={String(doc.id)} className="flex flex-wrap items-center gap-2">
              <Badge tone="info">{t(`enums.modelDocType.${doc.doc_type}`)}</Badge>
              <a href={`/documents/${doc.document_id}`} className="text-accent underline">{String(doc.title)}</a>
              <span className="text-xs text-muted">{[doc.revision ? `${t("fields.revision")} ${doc.revision}` : null, doc.language, doc.model ? null : t("gmao.docs.allModels")].filter(Boolean).join(" · ")}</span>
            </li>))}</ul>
        )}
      </section>

      <section id="accessoires" className="mt-6 scroll-mt-20">
        <div className="mb-2 flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">{t("gmao.accessories.title")}</h2>
          {canEdit && <CreateRecordButton kind="equipmentAccessory" title={t("gmao.accessories.new")} label={t("gmao.accessories.new")} size="sm" variant="outline" context={{ equipment_id: id }} />}</div>
        {data.accessories.length === 0 ? <p className="text-sm text-muted">{t("gmao.accessories.empty")}</p> : (
          <DataTable rows={data.accessories} rowKey={(r) => String(r.id)} columns={[
            { key: "d", header: t("fields.designation"), render: (r) => <>{canEdit
              ? <EditRecordTrigger kind="equipmentAccessory" title={String(r.designation)} initial={r} context={{ equipment_id: id }}>{String(r.designation)}</EditRecordTrigger>
              : String(r.designation)}<span className="block text-xs text-muted">{[r.reference, r.serial_number ? `SN ${r.serial_number}` : null, r.consumable ? t("fields.consumable") : null, r.notes].filter(Boolean).join(" · ")}</span></> },
            { key: "q", header: t("fields.quantity"), className: "text-right", render: (r) => String(r.quantity) },
            { key: "x", header: t("fields.expires_on"), hideOnMobile: true, className: "whitespace-nowrap", render: (r) => r.expires_on
              ? <span className={isoDay(r.expires_on) < today ? "text-danger" : undefined}>{d(r.expires_on)}</span> : "—" },
            { key: "s", header: t("fields.status"), render: (r) => <StatusBadge kind="accessoryStatus" value={String(r.status)} /> },
            ...(canEdit ? [{ key: "del", header: "", className: "text-right", render: (r: Record<string, unknown>) => <GmaoDelete kind="accessory" id={String(r.id)} /> }] : []),
          ]} />
        )}
      </section>

      {data.workshop.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 text-sm font-semibold">{t("gmao.workshop.history")}</h2>
          <ul className="space-y-1 text-sm">{data.workshop.map((w) => (
            <li key={String(w.id)} className="flex flex-wrap items-center gap-2">
              <Link href={`/biomedical/bases/${w.project_id}?tab=atelier`} className="font-mono text-xs text-accent hover:underline">{String(w.code)}</Link>
              <span className="text-xs text-muted">{d(w.received_on)}{w.released_on ? ` → ${d(w.released_on)}` : ""}</span>
              <StatusBadge kind="workshopStatus" value={String(w.status)} />{w.outcome ? <StatusBadge kind="workshopOutcome" value={String(w.outcome)} /> : null}
              {w.diagnosis ? <span className="text-xs">{String(w.diagnosis)}</span> : null}
            </li>))}</ul>
        </section>
      )}

      <section id="historique" className="mt-6 scroll-mt-20">
        <h2 className="mb-2 text-sm font-semibold">{t("bio.equipment.history")}</h2>
        {data.history.length === 0 ? <EmptyState title={t("bio.itv.empty")} /> : (
          <DataTable rows={data.history} rowKey={(r) => String(r.id)} columns={[
            { key: "t", header: t("fields.title"), render: (r) => <Link href={`/biomedical/interventions/${r.id}`} className="font-medium hover:underline">{String(r.title)}
              <span className="block text-xs font-normal text-muted">{String(r.code)} · {(r.types as string[]).map((x) => t(`enums.interventionType.${x}`)).join(", ")}</span></Link> },
            { key: "d", header: t("fields.started_on"), className: "whitespace-nowrap", render: (r) => d(r.started_on) },
            { key: "s", header: t("fields.status"), render: (r) => <span className="inline-flex flex-wrap gap-1"><StatusBadge kind="interventionStatus" value={String(r.status)} />
              {r.result ? <StatusBadge kind="interventionResult" value={String(r.result)} /> : null}</span> },
          ]} />
        )}
      </section>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <section>
          <h2 className="mb-2 text-sm font-semibold">{t("gmao.equipment.base")}</h2>
          {data.base
            ? <p className="flex items-center gap-2 text-sm"><Link href={`/biomedical/bases/${data.base.id}`} className="hover:underline"><span className="font-mono text-xs text-muted">{String(data.base.code)}</span> {String(data.base.title)}</Link>
                {canEdit && <BioDelete kind="projectEquipment" id={String(data.base.id)} extra={id} label={t("gmao.parc.detach")} />}</p>
            : <p className="text-sm text-muted">{t("gmao.equipment.noBase")}</p>}
          {data.transfers.length > 0 && <>
            <h3 className="mb-1 mt-3 text-xs font-semibold text-muted">{t("gmao.equipment.transfers")}</h3>
            <ul className="space-y-0.5 text-xs text-muted">{data.transfers.map((x, i) => <li key={i}>{fmt.dateTime(new Date(String(x.transferred_at)), { dateStyle: "medium" })} — {t("gmao.equipment.from", { from: String(x.from_code ?? "—"), to: String(x.to_code ?? "—") })}{x.author ? ` · ${x.author}` : ""}</li>)}</ul>
          </>}
        </section>
        <section>
          <h2 className="mb-2 text-sm font-semibold">{t("bio.itv.reservations")}</h2>
          {data.reservations.length === 0 ? <p className="text-sm text-muted">—</p> : (
            <ul className="space-y-1 text-sm">{data.reservations.map((r) => <li key={String(r.id)} className="flex flex-wrap items-center gap-2">
              <StatusBadge kind="reservationStatus" value={String(r.status)} />{r.is_blocking ? <Badge tone="danger">{t("bio.pv.blocking")}</Badge> : null}
              <Link href={`/projects/${r.project_id}?tab=risques`} className="hover:underline">{String(r.title)}</Link></li>)}</ul>
          )}
        </section>
      </div>
    </>
  );
}
