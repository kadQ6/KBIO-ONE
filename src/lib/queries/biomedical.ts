import "server-only";
import type { Tx } from "@/lib/db";

/** Détail complet d'une intervention (sous RLS) : utilisé par la fiche et par le PV. */
export async function loadIntervention(tx: Tx, id: string) {
  const [itv] = await tx`SELECT i.*, p.code AS project_code, p.title AS project_title, o.name AS client_name, s.name AS site_name,
      lu.full_name AS lead_name, vu.full_name AS validator_name, au.full_name AS authorizer_name, app.blocking_reservations(i.id) AS blocking,
      (SELECT title FROM reservations WHERE id = i.suspended_reservation_id) AS suspended_reason
    FROM interventions i JOIN projects p ON p.id = i.project_id LEFT JOIN organizations o ON o.id = p.client_org_id
    LEFT JOIN sites s ON s.id = i.site_id LEFT JOIN users lu ON lu.id = i.lead_id LEFT JOIN users vu ON vu.id = i.validated_by
    LEFT JOIN users au ON au.id = i.authorized_by WHERE i.id = ${id}`;
  if (!itv) return null;
  const [equipment, measurements, attendees, reservations, signatures, photos, documents, reports, parts, workers, checklists, checkItems, tools, partReservations] = await Promise.all([
    tx`SELECT ie.id, ie.result, ie.notes, e.id AS equipment_id, e.code, e.designation, e.manufacturer, e.model, e.serial_number
       FROM intervention_equipment ie JOIN equipment e ON e.id = ie.equipment_id WHERE ie.intervention_id = ${id} ORDER BY e.code`,
    tx`SELECT m.*, e.code AS equipment_code FROM measurements m LEFT JOIN equipment e ON e.id = m.equipment_id WHERE m.intervention_id = ${id} ORDER BY m.measured_at, m.label`,
    tx`SELECT * FROM training_attendees WHERE intervention_id = ${id} ORDER BY full_name`,
    tx`SELECT r.*, e.code AS equipment_code, u.full_name AS lifted_by_name FROM reservations r LEFT JOIN equipment e ON e.id = r.equipment_id LEFT JOIN users u ON u.id = r.lifted_by
       WHERE r.intervention_id = ${id} OR (r.equipment_id IN (SELECT equipment_id FROM intervention_equipment WHERE intervention_id = ${id}) AND r.status <> 'levee')
       ORDER BY r.is_blocking DESC, r.created_at`,
    tx`SELECT id, signer_name, signer_role, image_png, sha256, signed_at FROM signatures WHERE intervention_id = ${id} ORDER BY signed_at`,
    tx`SELECT ph.id, ph.caption, d.id AS document_id, d.filename, d.mime_type, d.storage_key FROM intervention_photos ph JOIN documents d ON d.id = ph.document_id
       WHERE ph.intervention_id = ${id} ORDER BY ph.created_at`,
    tx`SELECT x.id, x.caption, d.id AS document_id, d.filename FROM intervention_documents x JOIN documents d ON d.id = x.document_id
       WHERE x.intervention_id = ${id} ORDER BY x.created_at`,
    tx`SELECT r.report_no, r.intervention_status, r.created_at, r.document_id, u.full_name AS author FROM intervention_reports r LEFT JOIN users u ON u.id = r.created_by
       WHERE r.intervention_id = ${id} ORDER BY r.report_no DESC`,
    tx`SELECT sm.quantity, sm.moved_on, p.reference, p.designation, p.unit FROM stock_movements sm JOIN parts p ON p.id = sm.part_id
       WHERE sm.intervention_id = ${id} ORDER BY sm.created_at`,
    tx`SELECT w.id, w.hours, w.notes, t.full_name, t.company, t.hourly_rate FROM intervention_workers w JOIN gmao_technicians t ON t.id = w.technician_id
       WHERE w.intervention_id = ${id} ORDER BY t.full_name`,
    tx`SELECT c.id, c.protocol_id, c.protocol_name, c.protocol_revision, e.code AS equipment_code FROM intervention_checklists c
       LEFT JOIN equipment e ON e.id = c.equipment_id WHERE c.intervention_id = ${id} ORDER BY c.created_at`,
    tx`SELECT * FROM checklist_results WHERE intervention_id = ${id} ORDER BY position, created_at`,
    tx`SELECT it.id, it.calibration_due_on, t.id AS tool_id, t.code, t.kind, t.designation FROM intervention_tools it JOIN tools t ON t.id = it.tool_id
       WHERE it.intervention_id = ${id} ORDER BY t.code`,
    tx`SELECT r.id, r.status, r.quantity::float AS quantity, r.consumed::float AS consumed, r.needed_on, r.note, p.reference, p.designation, p.unit
       FROM part_reservations r JOIN parts p ON p.id = r.part_id WHERE r.intervention_id = ${id} ORDER BY (r.status <> 'active'), p.reference`,
  ]);
  return { itv, equipment, measurements, attendees, reservations, signatures, photos, documents, reports, parts, workers, checklists, checkItems, tools, partReservations };
}
export type InterventionDetail = NonNullable<Awaited<ReturnType<typeof loadIntervention>>>;
