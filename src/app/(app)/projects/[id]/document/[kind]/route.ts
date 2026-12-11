import { getTranslations } from "next-intl/server";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { DOC_KINDS, DOC_LAYOUT, indicatorAllowed, type DocKind } from "@/lib/domain/project-natures";
import { pdfSafe, renderInterventionReport, type ReportData } from "@/lib/pdf/intervention-report";
import { loadDocumentBlocks, loadProjectNature } from "@/lib/queries/project-nature";
import { serverToday } from "@/lib/time/server";

const UUID = /^[0-9a-f-]{36}$/i;
type R = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/**
 * Documents du modèle de projet (PDF aux couleurs K'BIO), générés à la demande à partir des données réelles,
 * lus sous RLS. Seuls les documents retenus par le modèle (personnalisé ou non) sont servis.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; kind: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  if (!can(user.role, "projects.view")) return new Response("Not found", { status: 404 });
  const { id, kind } = await params;
  if (!UUID.test(id) || !(DOC_KINDS as readonly string[]).includes(kind)) return new Response("Bad request", { status: 400 });
  const t = await getTranslations();
  const today = await serverToday();
  const canBio = can(user.role, "biomedical.view");
  const canPurch = can(user.role, "purchases.view");
  const access = { bio: canBio, purchases: canPurch, finance: can(user.role, "finance.project") };

  const out = await dbAsCurrentUser(async (tx, u) => {
    const [p] = await tx`SELECT p.*, p.start_date::text AS start_iso, p.end_date::text AS end_iso, o.name AS client_name, le.code AS entity_code, le.name AS entity_name, m.full_name AS manager_name
      FROM projects p JOIN legal_entities le ON le.id = p.legal_entity_id LEFT JOIN organizations o ON o.id = p.client_org_id LEFT JOIN users m ON m.id = p.manager_id
      WHERE p.id = ${id}`;
    if (!p) return null;
    const nat = await loadProjectNature(tx, p, today);
    if (!nat.template.documents.includes(kind as DocKind)) return null;
    const blocks = await loadDocumentBlocks(tx, id);
    const [tenant] = await tx`SELECT name FROM tenants WHERE id = ${u.tenantId}`;
    return { p, nat, blocks, tenant: s(tenant?.name) };
  });
  if (!out) return new Response("Not found", { status: 404 });
  const { p, nat, blocks, tenant } = out;
  const tpl = nat.template;
  const yes = t("common.yes"), no = t("common.no");

  const sections: ReportData["sections"] = [];
  for (const b of DOC_LAYOUT[kind as DocKind]) {
    if (b === "data") {
      const rows = [...tpl.fields.map((f) => [t(`projects.nature.fields.${f.key}`), s(nat.data[f.key])]), ...tpl.extraFields.map((f) => [f.label, s(nat.data[f.key])])];
      if (rows.length) sections.push({ title: t("projects.nature.dataTitle"), table: { header: [t("projects.nature.field"), t("projects.nature.value")], rows: rows.map((r) => [r[0]!, r[1] || "—"]), widths: [2, 3] } });
    } else if (b === "phases") {
      if (tpl.phases.length) sections.push({ title: t("projects.nature.phases"), table: {
        header: [t("projects.nature.phase"), t("fields.status"), t("fields.due_date")],
        rows: nat.progress.phases.map((ph) => [ph.label, t(`projects.nature.state.${ph.state}`), ph.milestone ? ph.milestone.due : "—"]), widths: [3, 2, 2] } });
    } else if (b === "indicators") {
      const rows = tpl.indicators.filter((k) => indicatorAllowed(k, access)).map((k) => {
        const v = nat.indicators[k];
        return [t(`projects.nature.ind.${k}`), v.total !== undefined ? `${v.value} / ${v.total}` : String(v.value)];
      });
      if (rows.length) sections.push({ title: t("projects.nature.indicators"), table: { header: [t("projects.nature.indicator"), t("projects.nature.value")], rows, widths: [3, 1] } });
    } else if (b === "equipment" && canBio) {
      sections.push(blocks.equipment.length
        ? { title: t("projects.nature.doc.equipment"), table: { header: [t("fields.code"), t("fields.designation"), t("fields.manufacturer"), t("fields.model"), t("fields.serial_number")],
            rows: blocks.equipment.map((e: R) => [s(e.code), s(e.designation), s(e.manufacturer), s(e.model), s(e.serial_number)]), widths: [2, 4, 2, 2, 2] } }
        : { title: t("projects.nature.doc.equipment"), text: t("projects.nature.doc.none") });
    } else if (b === "measurements" && canBio) {
      sections.push(blocks.measurements.length
        ? { title: t("projects.nature.doc.measurements"), table: { header: [t("projects.nature.doc.intervention"), t("fields.label"), t("projects.nature.value"), t("projects.nature.doc.criterion"), t("projects.nature.doc.compliant")],
            rows: blocks.measurements.map((m: R) => [s(m.itv), s(m.label), `${s(m.value)} ${s(m.unit)}`.trim(), `${s(m.min_value) || "—"} … ${s(m.max_value) || "—"}`, m.compliant === null ? "—" : m.compliant ? yes : no]), widths: [2, 4, 2, 2, 1] } }
        : { title: t("projects.nature.doc.measurements"), text: t("projects.nature.doc.none") });
    } else if (b === "reservations") {
      sections.push(blocks.reservations.length
        ? { title: t("projects.nature.doc.reservations"), table: { header: [t("fields.title"), t("fields.status"), t("projects.nature.doc.blocking")],
            rows: blocks.reservations.map((r: R) => [s(r.title), t(`enums.reservationStatus.${s(r.status)}`), r.is_blocking ? yes : no]), widths: [5, 2, 1] } }
        : { title: t("projects.nature.doc.reservations"), text: t("projects.nature.doc.noReservation") });
    } else if (b === "orders" && canPurch) {
      sections.push(blocks.orders.length
        ? { title: t("projects.nature.doc.orders"), table: { header: [t("fields.reference"), t("fields.supplier_org_id"), t("fields.status"), t("fields.ordered_on"), t("projects.nature.doc.lines")],
            rows: blocks.orders.map((o: R) => [s(o.reference), s(o.supplier), t(`enums.poStatus.${s(o.status)}`), s(o.ordered_on) || "—", s(o.lines)]), widths: [2, 3, 2, 2, 1] } }
        : { title: t("projects.nature.doc.orders"), text: t("projects.nature.doc.none") });
    } else if (b === "actions") {
      sections.push(blocks.actions.length
        ? { title: t(kind === "rapport_audit" ? "projects.nature.doc.recommendations" : "projects.tabs.actions"), table: { header: [t("fields.title"), t("fields.status"), t("fields.due_date")],
            rows: blocks.actions.map((a: R) => [s(a.title), t(`enums.actionStatus.${s(a.status)}`), s(a.due) || "—"]), widths: [5, 2, 2] } }
        : { title: t(kind === "rapport_audit" ? "projects.nature.doc.recommendations" : "projects.tabs.actions"), text: t("projects.nature.doc.none") });
    } else if (b === "risks") {
      sections.push(blocks.risks.length
        ? { title: t(kind === "rapport_audit" ? "projects.nature.doc.findings" : "projects.tabs.risques"), table: { header: [t("fields.title"), t("fields.status"), t("projects.nature.doc.criticity")],
            rows: blocks.risks.map((r: R) => [s(r.title), t(`enums.riskStatus.${s(r.status)}`), s(r.criticity)]), widths: [5, 2, 1] } }
        : { title: t(kind === "rapport_audit" ? "projects.nature.doc.findings" : "projects.tabs.risques"), text: t("projects.nature.doc.none") });
    } else if (b === "signatures") {
      sections.push({ title: t("projects.nature.doc.signatures"), table: {
        header: [t("projects.nature.doc.party"), t("projects.nature.doc.name"), t("projects.nature.doc.date"), t("projects.nature.doc.signature")],
        rows: [[tenant || "K'BIO", "", "", "\n\n"], [s(p.client_name) || t("projects.client"), "", "", "\n\n"]], widths: [2, 3, 2, 3] } });
    }
  }

  const title = `${t(`projects.nature.docs.${kind}`)} — ${s(p.code)}`;
  const pdf = await renderInterventionReport({
    title, reportNo: 0, generatedAt: today, tenantName: tenant, status: "", statusLabel: "", draft: false,
    subtitle: `${s(p.title)} · ${t(`enums.projectType.${s(p.project_type)}`)} · ${today}`,
    fields: [
      [t("projects.client"), s(p.client_name)], [t("projects.entity"), `${s(p.entity_code)} — ${s(p.entity_name)}`],
      [t("projects.manager"), s(p.manager_name)], [t("fields.country"), s(p.country)], [t("fields.contract_ref"), s(p.contract_ref)],
      [t("projects.dates"), `${s(p.start_iso) || "—"} → ${s(p.end_iso) || "—"}`],
    ],
    sections, signatures: [], photos: [],
    footer: `${s(p.code)} · ${t(`projects.nature.docs.${kind}`)} · ${today}`,
  });
  const filename = pdfSafe(`${kind}-${s(p.code)}.pdf`).replace(/[^A-Za-z0-9._-]/g, "_");
  return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${filename}"`, "Cache-Control": "no-store" } });
}
