import type { Tx } from "@/lib/db";
import type { ProjectType } from "@/lib/domain/enums";
import { effectiveTemplate, phaseProgress, type Indicator, type MilestoneLite } from "@/lib/domain/project-natures";

export type IndicatorValue = { value: number; total?: number };
type R = Record<string, unknown>;

/** Équipements du projet (equipment.project_id, non archivés). */
const EQUIP = (tx: Tx, id: string) => tx`SELECT e.id FROM equipment e WHERE e.archived_at IS NULL AND e.project_id = ${id}`;

/** Toutes les mesures en une requête : chaque sous-requête passe par la RLS de l'utilisateur. */
export async function loadIndicators(tx: Tx, id: string, today: string): Promise<Record<Indicator, IndicatorValue>> {
  const [r] = await tx`
    WITH eq AS (${EQUIP(tx, id)}),
    itv AS (SELECT * FROM interventions WHERE project_id = ${id} AND status = 'validee')
    SELECT
      (SELECT count(*) FROM milestones WHERE project_id = ${id} AND status NOT IN ('atteint','annule') AND achieved_on IS NULL AND due_date < ${today}::date)::int AS milestones_late,
      (SELECT count(*) FROM eq)::int AS equipment,
      (SELECT count(*) FROM itv WHERE 'installation' = ANY(types))::int AS installations,
      (SELECT count(*) FROM itv WHERE 'mes' = ANY(types))::int AS mes,
      (SELECT count(*) FROM itv WHERE 'formation' = ANY(types))::int AS trainings,
      (SELECT count(*) FROM interventions WHERE project_id = ${id} AND authorization_status = 'autorisee')::int AS authorized,
      (SELECT count(*) FILTER (WHERE m.compliant) FROM measurements m JOIN interventions i ON i.id = m.intervention_id WHERE i.project_id = ${id} AND i.status <> 'annulee')::int AS measurements,
      (SELECT count(*) FILTER (WHERE m.compliant IS NOT NULL) FROM measurements m JOIN interventions i ON i.id = m.intervention_id WHERE i.project_id = ${id} AND i.status <> 'annulee')::int AS measurements_total,
      (SELECT count(*) FROM maintenance_plans WHERE active AND next_due_on < ${today}::date
         AND (project_id = ${id} OR equipment_id IN (SELECT id FROM eq)))::int AS preventive_overdue,
      (SELECT count(*) FROM work_orders WHERE project_id = ${id} AND status IN ('demande','planifie','en_cours'))::int AS work_orders_open,
      (SELECT count(*) FROM stock_movements WHERE project_id = ${id})::int AS parts_moves,
      (SELECT count(*) FROM contracts WHERE project_id = ${id})::int AS contracts,
      (SELECT count(*) FROM purchase_orders WHERE project_id = ${id} AND status IN ('demande','approuvee','envoyee','recue_partielle'))::int AS po_open,
      (SELECT count(*) FROM purchase_orders WHERE project_id = ${id} AND status = 'recue')::int AS po_received,
      (SELECT count(*) FROM reservations WHERE project_id = ${id} AND status <> 'levee')::int AS reservations_open,
      (SELECT count(*) FROM actions WHERE project_id = ${id} AND status NOT IN ('faite','annulee'))::int AS actions_open,
      (SELECT count(*) FROM risks WHERE project_id = ${id} AND status <> 'clos')::int AS risks_open,
      ((SELECT count(*) FROM inbox_items WHERE project_id = ${id} AND status = 'rattache')
        + (SELECT count(*) FROM intervention_reports ir JOIN interventions i ON i.id = ir.intervention_id WHERE i.project_id = ${id}))::int AS documents`;
  const n = (k: string) => Number((r as R)[k] ?? 0);
  return {
    phases: { value: 0 },
    milestones_late: { value: n("milestones_late") }, equipment: { value: n("equipment") }, installations: { value: n("installations") },
    mes: { value: n("mes") }, trainings: { value: n("trainings") }, authorized: { value: n("authorized") },
    measurements: { value: n("measurements"), total: n("measurements_total") }, preventive_overdue: { value: n("preventive_overdue") },
    work_orders_open: { value: n("work_orders_open") }, parts_moves: { value: n("parts_moves") }, contracts: { value: n("contracts") },
    po_open: { value: n("po_open") }, po_received: { value: n("po_received") }, reservations_open: { value: n("reservations_open") },
    actions_open: { value: n("actions_open") }, risks_open: { value: n("risks_open") }, documents: { value: n("documents") },
  };
}

export async function loadProjectNature(tx: Tx, project: R, today: string) {
  const id = String(project.id);
  const tpl = effectiveTemplate(project.project_type as ProjectType, project.template_config);
  const ms = await tx`SELECT id, title, due_date::text AS due, status, achieved_on::text AS achieved FROM milestones WHERE project_id = ${id} ORDER BY due_date, created_at`;
  const progress = phaseProgress(tpl.phases, ms.map((m) => ({ id: String(m.id), title: String(m.title), due: String(m.due), status: String(m.status), achieved: m.achieved ? String(m.achieved) : null }) as MilestoneLite), today);
  const indicators = await loadIndicators(tx, id, today);
  indicators.phases = { value: progress.done, total: tpl.phases.length };
  return { template: tpl, progress, indicators, data: (project.nature_data ?? {}) as Record<string, string | number> };
}
export type ProjectNatureData = Awaited<ReturnType<typeof loadProjectNature>>;

/** Blocs de données pour les documents générés. */
export async function loadDocumentBlocks(tx: Tx, id: string) {
  const [equipment, measurements, reservations, orders, actions, risks] = await Promise.all([
    tx`SELECT e.code, e.designation, e.manufacturer, e.model, e.serial_number, e.status FROM equipment e
       WHERE e.id IN (${EQUIP(tx, id)}) ORDER BY e.code LIMIT 500`,
    tx`SELECT m.label, m.value::text AS value, m.unit, m.min_value::text AS min_value, m.max_value::text AS max_value, m.compliant, i.code AS itv
       FROM measurements m JOIN interventions i ON i.id = m.intervention_id WHERE i.project_id = ${id} AND i.status <> 'annulee' ORDER BY m.measured_at LIMIT 500`,
    tx`SELECT r.title, r.status, r.is_blocking FROM reservations r WHERE r.project_id = ${id} ORDER BY r.created_at LIMIT 300`,
    tx`SELECT po.reference, po.status, o.name AS supplier, po.ordered_on::text AS ordered_on,
         (SELECT count(*) FROM po_lines l WHERE l.po_id = po.id)::int AS lines FROM purchase_orders po LEFT JOIN organizations o ON o.id = po.supplier_org_id
       WHERE po.project_id = ${id} AND po.status <> 'annulee' ORDER BY po.created_at LIMIT 300`,
    tx`SELECT a.title, a.status, a.due_date::text AS due FROM actions a WHERE a.project_id = ${id} AND a.status <> 'annulee' ORDER BY a.due_date NULLS LAST LIMIT 300`,
    tx`SELECT r.title, r.status, r.criticity FROM risks r WHERE r.project_id = ${id} ORDER BY r.criticity DESC LIMIT 300`,
  ]);
  return { equipment, measurements, reservations, orders, actions, risks };
}
