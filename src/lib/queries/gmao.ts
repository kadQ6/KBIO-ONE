import "server-only";
import type { Tx } from "@/lib/db";
import {
  COST_CATEGORIES, DEFAULT_TARGETS, allocateCosts, computeExtraKpis, computeKpis, downtimeHours, labourOf, natureOf, periodOf, planOccurrences, planningRow,
  workshopKpis, type GmaoKpis, type GmaoTargets, type WoLite,
} from "@/lib/domain/gmao";
import { D } from "@/lib/domain/money";

const today = () => new Date().toISOString().slice(0, 10);

/** Bases GMAO visibles (projets actifs) avec leurs compteurs ; équipements sans base. */
export async function loadBases(tx: Tx) {
  const rows = await tx`SELECT p.id, p.code, p.title, p.status, p.project_type, o.name AS client_name,
      (SELECT count(*)::int FROM equipment e WHERE e.project_id = p.id AND e.archived_at IS NULL) AS n_eq,
      (SELECT count(*)::int FROM equipment e WHERE e.project_id = p.id AND e.archived_at IS NULL AND e.status = 'en_panne') AS n_down,
      (SELECT count(*)::int FROM work_orders w WHERE w.project_id = p.id AND w.status IN ('demande','planifie','en_cours')) AS n_open,
      (SELECT count(*)::int FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id
        WHERE e.project_id = p.id AND mp.active AND e.archived_at IS NULL AND mp.next_due_on < current_date) AS n_late
    FROM projects p LEFT JOIN organizations o ON o.id = p.client_org_id
    WHERE p.archived_at IS NULL AND p.status NOT IN ('cloture_final','annule')
    ORDER BY (SELECT count(*) FROM equipment e WHERE e.project_id = p.id) DESC, p.code LIMIT 500`;
  const [orphans] = await tx`SELECT count(*)::int AS n FROM equipment WHERE project_id IS NULL AND archived_at IS NULL`;
  return { rows, orphans: Number(orphans?.n ?? 0) };
}

export async function loadBaseHeader(tx: Tx, projectId: string) {
  const [project] = await tx`SELECT p.id, p.code, p.title, p.currency, p.status, o.name AS client_name FROM projects p
    LEFT JOIN organizations o ON o.id = p.client_org_id WHERE p.id = ${projectId}`;
  if (!project) return null;
  const [settings] = await tx`SELECT * FROM gmao_settings WHERE project_id = ${projectId}`;
  const targets: GmaoTargets = settings
    ? { urgente: Number(settings.target_urgente_h), haute: Number(settings.target_haute_h), normale: Number(settings.target_normale_h), basse: Number(settings.target_basse_h) }
    : DEFAULT_TARGETS;
  return { project, settings: settings ?? null, targets };
}

/** Indicateurs de l'année (voir computeKpis pour les définitions). */
export async function loadKpis(tx: Tx, projectId: string, year: number, targets: GmaoTargets) {
  const yStart = `${year}-01-01`, yEnd = `${year + 1}-01-01`;
  const [equipment, orders, [prev], [late]] = await Promise.all([
    tx`SELECT status FROM equipment WHERE project_id = ${projectId} AND archived_at IS NULL`,
    tx`SELECT priority, status, equipment_down, equipment_id, reported_at, acknowledged_at, resolved_at FROM work_orders
       WHERE project_id = ${projectId} AND (reported_at < ${yEnd}::date AND (resolved_at IS NULL OR resolved_at >= ${yStart}::date) OR status IN ('demande','planifie','en_cours'))`,
    tx`SELECT count(*)::int AS n FROM intervention_equipment ie JOIN interventions i ON i.id = ie.intervention_id JOIN equipment e ON e.id = ie.equipment_id
       WHERE e.project_id = ${projectId} AND 'preventive' = ANY(i.types) AND i.status IN ('terminee','validee')
         AND i.started_on >= ${yStart}::date AND i.started_on < ${yEnd}::date`,
    tx`SELECT count(*)::int AS n FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id
       WHERE e.project_id = ${projectId} AND e.archived_at IS NULL AND mp.active
         AND mp.next_due_on < least(current_date, ${yEnd}::date)
         AND (${year} = extract(year FROM current_date)::int OR mp.next_due_on >= ${yStart}::date)`,
  ]);
  return computeKpis({
    year, now: new Date(), targets, equipment: equipment as unknown as { status: string }[], orders: orders as unknown as WoLite[],
    preventiveDone: Number(prev?.n ?? 0), preventiveLate: Number(late?.n ?? 0),
  });
}

/** Parc (global ou d'une base) filtré et paginé. base = id projet, « none » = sans base. */
export async function loadParc(tx: Tx, f: { base?: string | null; q?: string | null; status?: string | null; crit?: string | null; site?: string | null; country?: string | null; entity?: string | null; limit: number; offset: number }) {
  return tx`SELECT e.id, e.code, e.designation, e.family, e.manufacturer, e.model, e.serial_number, e.status, e.criticality, e.warranty_end, e.lifecycle_stage,
      s.name AS site_name, l.name AS location_name, p.code AS project_code, e.project_id,
      (SELECT min(next_due_on) FROM maintenance_plans mp WHERE mp.equipment_id = e.id AND mp.active) AS next_due,
      EXISTS (SELECT 1 FROM reservations r WHERE r.equipment_id = e.id AND r.is_blocking AND r.status <> 'levee') AS blocked,
      e.clinical_hold_reservation_id IS NOT NULL AS held
    FROM equipment e LEFT JOIN sites s ON s.id = e.site_id LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN projects p ON p.id = e.project_id
    WHERE e.archived_at IS NULL
      AND ${f.base === "none" ? tx`e.project_id IS NULL` : f.base ? tx`e.project_id = ${f.base}` : tx`true`}
      AND ${f.q ? tx`e.search @@ to_tsquery('simple', ${f.q})` : tx`true`}
      AND ${f.status ? tx`e.status = ${f.status}` : tx`true`} AND ${f.crit ? tx`e.criticality = ${f.crit}` : tx`true`}
      AND ${f.site ? tx`e.site_id = ${f.site}` : tx`true`}
      AND ${f.country ? tx`s.country = ${f.country}` : tx`true`}
      AND ${f.entity ? tx`p.legal_entity_id = ${f.entity}` : tx`true`}
    ORDER BY e.code LIMIT ${f.limit} OFFSET ${f.offset}`;
}

/** Sites de la base : sites rattachés au projet et sites portant des équipements de la base, avec emplacements et compteurs. */
export async function loadBaseSites(tx: Tx, projectId: string) {
  const sites = await tx`SELECT s.id, s.name, s.city, s.country, EXISTS (SELECT 1 FROM project_sites ps WHERE ps.project_id = ${projectId} AND ps.site_id = s.id) AS linked,
      (SELECT count(*)::int FROM equipment e WHERE e.project_id = ${projectId} AND e.site_id = s.id AND e.archived_at IS NULL) AS n_eq,
      (SELECT count(*)::int FROM equipment e WHERE e.project_id = ${projectId} AND e.site_id = s.id AND e.archived_at IS NULL AND e.status = 'en_panne') AS n_down
    FROM sites s WHERE s.archived_at IS NULL AND (s.id IN (SELECT site_id FROM project_sites WHERE project_id = ${projectId})
      OR s.id IN (SELECT site_id FROM equipment WHERE project_id = ${projectId} AND site_id IS NOT NULL)) ORDER BY s.name`;
  const locations = sites.length ? await tx`SELECT l.id, l.site_id, l.name, l.kind,
      (SELECT count(*)::int FROM equipment e WHERE e.project_id = ${projectId} AND e.location_id = l.id AND e.archived_at IS NULL) AS n_eq
    FROM locations l WHERE l.archived_at IS NULL AND l.site_id IN ${tx(sites.map((s) => s.id as string))} ORDER BY l.name` : [];
  const [noSite] = await tx`SELECT count(*)::int AS n FROM equipment WHERE project_id = ${projectId} AND site_id IS NULL AND archived_at IS NULL`;
  return { sites, locations, noSite: Number(noSite?.n ?? 0) };
}

/** Planning annuel : une ligne par plan actif (échéances calculées, réalisations = interventions préventives terminées/validées). */
export async function loadPlanning(tx: Tx, projectId: string, year: number) {
  const plans = await tx`SELECT mp.id, mp.label, mp.periodicity_months, mp.next_due_on::text AS next_due_on, mp.last_done_on, e.id AS equipment_id, e.code, e.designation,
      s.name AS site_name
    FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id LEFT JOIN sites s ON s.id = e.site_id
    WHERE e.project_id = ${projectId} AND e.archived_at IS NULL AND mp.active ORDER BY s.name NULLS LAST, e.code, mp.label LIMIT 2000`;
  const done = await tx`SELECT ie.equipment_id, i.started_on::text AS d FROM intervention_equipment ie JOIN interventions i ON i.id = ie.intervention_id
    JOIN equipment e ON e.id = ie.equipment_id
    WHERE e.project_id = ${projectId} AND 'preventive' = ANY(i.types) AND i.status IN ('terminee','validee')
      AND i.started_on >= ${`${year}-01-01`}::date AND i.started_on < ${`${year + 1}-01-01`}::date`;
  const byEq = new Map<string, string[]>();
  for (const r of done) byEq.set(String(r.equipment_id), [...(byEq.get(String(r.equipment_id)) ?? []), String(r.d)]);
  const t = today();
  return plans.map((p) => Object.assign({} as Record<string, unknown>, p, {
    cells: planningRow(planOccurrences(String(p.next_due_on), Number(p.periodicity_months), year), byEq.get(String(p.equipment_id)) ?? [], year, t),
  }));
}

export async function loadWorkOrders(tx: Tx, projectId: string, f: { status?: string | null; priority?: string | null; q?: string | null }) {
  return tx`SELECT w.*, e.code AS eq_code, e.designation AS eq_designation, u.full_name AS assignee_name, i.code AS itv_code
    FROM work_orders w LEFT JOIN equipment e ON e.id = w.equipment_id LEFT JOIN users u ON u.id = w.assignee_id LEFT JOIN interventions i ON i.id = w.intervention_id
    WHERE w.project_id = ${projectId}
      AND ${f.status === "all" ? tx`true` : f.status ? tx`w.status = ${f.status}` : tx`w.status IN ('demande','planifie','en_cours','resolu')`}
      AND ${f.priority ? tx`w.priority = ${f.priority}` : tx`true`}
      AND ${f.q ? tx`w.search @@ to_tsquery('simple', ${f.q})` : tx`true`}
    ORDER BY (w.status IN ('demande','planifie','en_cours')) DESC, array_position(ARRAY['urgente','haute','normale','basse'], w.priority), w.reported_at LIMIT 500`;
}

/** Budget de l'année : prévu par poste, réalisé (coûts saisis + main-d'œuvre = heures d'intervention × taux horaire). */
export async function loadBudget(tx: Tx, projectId: string, year: number, hourlyRate: string | null) {
  const yStart = `${year}-01-01`, yEnd = `${year + 1}-01-01`;
  const [lines, costs, hours] = await Promise.all([
    tx`SELECT * FROM gmao_budget_lines WHERE project_id = ${projectId} AND year = ${year} ORDER BY category`,
    tx`SELECT c.*, e.code AS eq_code, w.code AS wo_code FROM maintenance_costs c LEFT JOIN equipment e ON e.id = c.equipment_id LEFT JOIN work_orders w ON w.id = c.work_order_id
       WHERE c.project_id = ${projectId} AND c.incurred_on >= ${yStart}::date AND c.incurred_on < ${yEnd}::date ORDER BY c.incurred_on DESC LIMIT 1000`,
    tx`SELECT i.types, i.duration_hours::float AS duration_hours,
         coalesce((SELECT json_agg(json_build_object('hours', w.hours::float, 'rate', t.hourly_rate::float)) FROM intervention_workers w
           JOIN gmao_technicians t ON t.id = w.technician_id WHERE w.intervention_id = i.id), '[]'::json) AS workers
       FROM interventions i WHERE i.project_id = ${projectId} AND i.status IN ('terminee','validee')
       AND i.started_on >= ${yStart}::date AND i.started_on < ${yEnd}::date`,
  ]);
  // Pièces consommées par les interventions de la base, valorisées au coût moyen pondéré des entrées valorisées du magasin de la base
  const consumed = await tx`WITH pmp AS (SELECT part_id, sum(quantity * unit_cost) / sum(quantity) AS c FROM stock_movements
        WHERE project_id = ${projectId} AND kind = 'entree' AND unit_cost IS NOT NULL GROUP BY part_id)
    SELECT i.types, (-sm.quantity * pmp.c)::float AS value FROM stock_movements sm JOIN interventions i ON i.id = sm.intervention_id
    LEFT JOIN pmp ON pmp.part_id = sm.part_id
    WHERE sm.project_id = ${projectId} AND sm.moved_on >= ${yStart}::date AND sm.moved_on < ${yEnd}::date AND i.status <> 'annulee'`;
  let partsValue = D(0);
  for (const r of consumed) partsValue = partsValue.plus(D(Number(r.value ?? 0).toFixed(2)));
  const unvaluedParts = consumed.filter((r) => r.value === null).length;
  const rate = hourlyRate === null ? null : Number(hourlyRate);
  const per = hours.map((r) => ({ types: r.types as string[], ...labourOf({ duration_hours: r.duration_hours as number | null, workers: r.workers as { hours: number; rate: number | null }[] }, rate) }));
  const totalHours = per.reduce((a, r) => a.plus(D(r.hours)), D(0));
  const unpricedHours = per.reduce((a, r) => a + r.unpricedHours, 0);
  const labourSum = per.reduce((a, r) => a.plus(D(r.cost.toFixed(2))), D(0));
  const labour = labourSum.gt(0) ? labourSum : null;
  const byCat = Object.fromEntries(COST_CATEGORIES.map((c) => [c, { planned: D(0), actual: D(0), line: null as Record<string, unknown> | null }]));
  for (const l of lines) { const x = byCat[String(l.category)]!; x.planned = D(l.amount as string); x.line = l; }
  for (const c of costs) byCat[String(c.category)]!.actual = byCat[String(c.category)]!.actual.plus(D(c.amount as string));
  if (labour) byCat.main_oeuvre!.actual = byCat.main_oeuvre!.actual.plus(labour);
  byCat.pieces!.actual = byCat.pieces!.actual.plus(partsValue);
  const byNature = { preventif: D(0), correctif: D(0), autre: D(0) };
  for (const c of costs) byNature[c.nature as keyof typeof byNature] = byNature[c.nature as keyof typeof byNature].plus(D(c.amount as string));
  for (const r of per) { const n = natureOf(r.types); byNature[n] = byNature[n].plus(D(r.cost.toFixed(2))); }
  for (const r of consumed) if (r.value !== null) { const n = natureOf(r.types as string[]); byNature[n] = byNature[n].plus(D(Number(r.value).toFixed(2))); }
  const planned = Object.values(byCat).reduce((a, x) => a.plus(x.planned), D(0));
  const actual = Object.values(byCat).reduce((a, x) => a.plus(x.actual), D(0));
  return { byCat, byNature, planned, actual, costs, totalHours, labour, unpricedHours, partsValue, unvaluedParts };
}

/** Référentiels d'une base : techniciens, protocoles (nombre de points), ECME et outillage (base + communs). */
export async function loadReferentials(tx: Tx, projectId: string) {
  const [technicians, protocols, tools] = await Promise.all([
    tx`SELECT t.*, u.full_name AS user_name,
         (SELECT coalesce(sum(w.hours), 0)::float FROM intervention_workers w WHERE w.technician_id = t.id) AS total_hours
       FROM gmao_technicians t LEFT JOIN users u ON u.id = t.user_id WHERE t.project_id = ${projectId} ORDER BY t.active DESC, t.full_name`,
    tx`SELECT p.*, (SELECT count(*)::int FROM gmao_protocol_items i WHERE i.protocol_id = p.id) AS n_items
       FROM gmao_protocols p WHERE p.project_id = ${projectId} ORDER BY p.active DESC, p.intervention_type, p.name`,
    tx`SELECT t.*, t.calibration_due_on::text AS due, t.last_calibrated_on::text AS last FROM tools t
       WHERE t.project_id = ${projectId} OR t.project_id IS NULL ORDER BY t.status = 'reforme', t.kind, t.code LIMIT 1000`,
  ]);
  return { technicians, protocols, tools };
}

export async function loadProtocol(tx: Tx, id: string) {
  const [protocol] = await tx`SELECT p.*, pr.code AS project_code, app.project_manage_ok(p.tenant_id, p.project_id) AS manage
    FROM gmao_protocols p JOIN projects pr ON pr.id = p.project_id WHERE p.id = ${id}`;
  if (!protocol) return null;
  const [items, uses, failing] = await Promise.all([
    tx`SELECT * FROM gmao_protocol_items WHERE protocol_id = ${id} ORDER BY position, created_at`,
    // Checklists issues du protocole : intervention, équipement, points non conformes et obligatoires manquants
    tx`SELECT c.id, c.protocol_revision, i.id AS intervention_id, i.code, i.title, i.started_on::text AS started_on, i.status, e.code AS equipment_code,
         count(r.id) FILTER (WHERE r.outcome = 'nok')::int AS nok, count(r.id) FILTER (WHERE r.required AND r.outcome IS NULL)::int AS missing
       FROM intervention_checklists c JOIN interventions i ON i.id = c.intervention_id LEFT JOIN equipment e ON e.id = c.equipment_id
       LEFT JOIN checklist_results r ON r.checklist_id = c.id
       WHERE c.protocol_id = ${id} AND i.status <> 'annulee' GROUP BY c.id, i.id, e.code ORDER BY i.started_on DESC NULLS LAST, c.created_at DESC LIMIT 300`,
    tx`SELECT r.label, count(*)::int AS n FROM checklist_results r JOIN intervention_checklists c ON c.id = r.checklist_id
       WHERE c.protocol_id = ${id} AND r.outcome = 'nok' GROUP BY r.label ORDER BY n DESC, r.label LIMIT 3`,
  ]);
  return { protocol, items, uses, failing };
}

/** Instrument : étalonnages et interventions où il a été utilisé (traçabilité en cas d'étalonnage non conforme). */
export async function loadTool(tx: Tx, id: string) {
  const [tool] = await tx`SELECT t.*, t.calibration_due_on::text AS due, pr.code AS project_code,
      (t.project_id IS NULL OR app.project_write_ok(t.tenant_id, t.project_id)) AS write
    FROM tools t LEFT JOIN projects pr ON pr.id = t.project_id WHERE t.id = ${id}`;
  if (!tool) return null;
  const [calibrations, uses] = await Promise.all([
    tx`SELECT c.*, u.full_name AS author FROM tool_calibrations c LEFT JOIN users u ON u.id = c.created_by WHERE c.tool_id = ${id} ORDER BY c.calibrated_on DESC, c.created_at DESC`,
    tx`SELECT it.calibration_due_on, i.id, i.code, i.title, i.started_on, i.status, p.code AS project_code FROM intervention_tools it
       JOIN interventions i ON i.id = it.intervention_id JOIN projects p ON p.id = i.project_id WHERE it.tool_id = ${id} ORDER BY i.started_on DESC LIMIT 500`,
  ]);
  return { tool, calibrations, uses };
}

/**
 * Stock d'une base : pièces présentes dans son magasin ou suivies (seuil), niveau base / central, seuil, emplacement,
 * coût moyen pondéré et valeur ; derniers mouvements du magasin.
 */
export async function loadStock(tx: Tx, projectId: string, q: string | null) {
  const [parts, moves] = await Promise.all([
    tx`WITH base AS (SELECT part_id, sum(quantity) AS lvl FROM stock_movements WHERE project_id = ${projectId} GROUP BY part_id),
          central AS (SELECT part_id, sum(quantity) AS lvl FROM stock_movements WHERE project_id IS NULL GROUP BY part_id),
          resv AS (SELECT part_id, sum(quantity - consumed) AS q FROM part_reservations WHERE project_id = ${projectId} AND status = 'active' GROUP BY part_id),
          pmp AS (SELECT part_id, sum(quantity * unit_cost) / sum(quantity) AS c FROM stock_movements
                  WHERE project_id = ${projectId} AND kind = 'entree' AND unit_cost IS NOT NULL GROUP BY part_id)
       SELECT p.id, p.reference, p.designation, p.unit, coalesce(b.lvl, 0)::float AS level, coalesce(c.lvl, 0)::float AS central,
         sl.id AS level_id, sl.min_qty::float AS min_qty, sl.bin, sl.version AS level_version, pmp.c::float AS pmp,
         coalesce(rv.q, 0)::float AS reserved
       FROM parts p LEFT JOIN base b ON b.part_id = p.id LEFT JOIN central c ON c.part_id = p.id LEFT JOIN pmp ON pmp.part_id = p.id LEFT JOIN resv rv ON rv.part_id = p.id
       LEFT JOIN stock_levels sl ON sl.part_id = p.id AND sl.project_id = ${projectId}
       WHERE p.archived_at IS NULL AND (b.part_id IS NOT NULL OR sl.id IS NOT NULL OR rv.part_id IS NOT NULL)
         AND (${q}::text IS NULL OR p.reference ILIKE '%' || ${q} || '%' OR p.designation ILIKE '%' || ${q} || '%')
       ORDER BY p.reference LIMIT 1000`,
    tx`SELECT sm.id, sm.kind, sm.quantity::float AS quantity, sm.moved_on, sm.unit_cost, sm.notes, p.reference, p.designation, p.unit,
         i.id AS itv_id, i.code AS itv_code, u.full_name AS author,
         (SELECT coalesce(op.code, '—') FROM stock_movements o LEFT JOIN projects op ON op.id = o.project_id WHERE o.transfer_id = sm.transfer_id AND o.id <> sm.id) AS other_store
       FROM stock_movements sm JOIN parts p ON p.id = sm.part_id LEFT JOIN interventions i ON i.id = sm.intervention_id LEFT JOIN users u ON u.id = sm.created_by
       WHERE sm.project_id = ${projectId} ORDER BY sm.created_at DESC LIMIT 100`,
  ]);
  return { parts, moves };
}

/** Atelier d'une base : passages (ouverts d'abord) et indicateurs de l'année. */
export async function loadWorkshop(tx: Tx, projectId: string, year: number, all: boolean) {
  const jobs = await tx`SELECT j.*, j.received_on::text AS received, j.released_on::text AS released, e.code AS eq_code, e.designation AS eq_designation,
      w.code AS wo_code, i.code AS itv_code
    FROM workshop_jobs j JOIN equipment e ON e.id = j.equipment_id LEFT JOIN work_orders w ON w.id = j.work_order_id LEFT JOIN interventions i ON i.id = j.intervention_id
    WHERE j.project_id = ${projectId} ORDER BY (j.status = 'sorti'), j.received_on DESC LIMIT 1000`;
  const kpis = workshopKpis(jobs.map((j) => ({ status: String(j.status), received_on: String(j.received), released_on: (j.released as string | null) ?? null, outcome: (j.outcome as string | null) ?? null })), year);
  return { jobs: all ? jobs : jobs.filter((j) => j.status !== "sorti" || String(j.released ?? "").startsWith(String(year))), kpis };
}

/** Interventions terminées/validées de l'année avec main-d'œuvre, pièces valorisées et équipements concernés. */
async function yearInterventions(tx: Tx, projectId: string, year: number, hourlyRate: number | null) {
  const yStart = `${year}-01-01`, yEnd = `${year + 1}-01-01`;
  const rows = await tx`WITH pmp AS (SELECT part_id, sum(quantity * unit_cost) / sum(quantity) AS c FROM stock_movements
        WHERE project_id = ${projectId} AND kind = 'entree' AND unit_cost IS NOT NULL GROUP BY part_id)
    SELECT i.id, i.types, i.duration_hours::float AS duration_hours,
      coalesce((SELECT json_agg(json_build_object('hours', w.hours::float, 'rate', t.hourly_rate::float)) FROM intervention_workers w
        JOIN gmao_technicians t ON t.id = w.technician_id WHERE w.intervention_id = i.id), '[]'::json) AS workers,
      coalesce((SELECT sum(-sm.quantity * pmp.c) FROM stock_movements sm JOIN pmp ON pmp.part_id = sm.part_id WHERE sm.intervention_id = i.id), 0)::float AS parts,
      coalesce((SELECT array_agg(ie.equipment_id::text) FROM intervention_equipment ie WHERE ie.intervention_id = i.id), '{}') AS equipment_ids
    FROM interventions i WHERE i.project_id = ${projectId} AND i.status IN ('terminee','validee')
      AND i.started_on >= ${yStart}::date AND i.started_on < ${yEnd}::date`;
  return rows.map((r) => {
    const lab = labourOf({ duration_hours: r.duration_hours as number | null, workers: r.workers as { hours: number; rate: number | null }[] }, hourlyRate);
    return { types: r.types as string[], hours: lab.hours, cost: lab.cost + Number(r.parts), equipmentIds: r.equipment_ids as string[] };
  });
}

/**
 * Indicateurs complémentaires (taux de panne, part du préventif, backlog, coûts rapportés au parc) et classement des équipements
 * (coût de maintenance réparti, pannes, heures d'arrêt) pour l'année.
 */
export async function loadExtraIndicators(tx: Tx, projectId: string, year: number, k: GmaoKpis, totalCost: number, hourlyRate: string | null) {
  const yStart = `${year}-01-01`, yEnd = `${year + 1}-01-01`;
  const now = new Date();
  const { start, end, hours } = periodOf(year, now);
  const rate = hourlyRate === null ? null : Number(hourlyRate);
  const [itv, [ws], [parc], direct, orders, equipment] = await Promise.all([
    yearInterventions(tx, projectId, year, rate),
    tx`SELECT count(*)::int AS n FROM workshop_jobs WHERE project_id = ${projectId} AND status <> 'sorti'`,
    // Audit 2026-12 : seules les valeurs exprimées dans la devise du projet (celle des coûts) entrent dans le ratio ; les autres sont comptées à part
    tx`SELECT coalesce(sum(e.acquisition_value) FILTER (WHERE e.acquisition_currency = p.currency), 0)::float AS v,
         count(e.acquisition_value) FILTER (WHERE e.acquisition_currency = p.currency)::int AS n,
         count(e.acquisition_value) FILTER (WHERE e.acquisition_currency IS DISTINCT FROM p.currency)::int AS other
       FROM equipment e JOIN projects p ON p.id = e.project_id
       WHERE e.project_id = ${projectId} AND e.archived_at IS NULL AND e.status NOT IN ('reforme','hors_service','en_stock')`,
    tx`SELECT equipment_id::text AS e, amount::float AS amount FROM maintenance_costs WHERE project_id = ${projectId}
       AND incurred_on >= ${yStart}::date AND incurred_on < ${yEnd}::date`,
    tx`SELECT priority, status, equipment_down, equipment_id::text AS equipment_id, reported_at, acknowledged_at, resolved_at FROM work_orders
       WHERE project_id = ${projectId} AND equipment_id IS NOT NULL AND reported_at < ${yEnd}::date AND (resolved_at IS NULL OR resolved_at >= ${yStart}::date)`,
    tx`SELECT e.id::text AS id, e.code, e.designation, e.manufacturer, e.model,
         CASE WHEN e.acquisition_currency = p.currency THEN e.acquisition_value::float END AS acquisition_value
       FROM equipment e JOIN projects p ON p.id = e.project_id WHERE e.project_id = ${projectId}`,
  ]);
  const extra = computeExtraKpis({
    failures: k.failures, tracked: k.inServiceBase, periodHours: hours, interventions: itv,
    openOrders: k.openOrders, openWorkshop: Number(ws?.n ?? 0), preventiveLate: k.preventiveLate,
    totalCost, parcValue: Number(parc?.v ?? 0),
  });
  const alloc = allocateCosts([
    ...direct.map((c) => ({ equipmentIds: c.e ? [String(c.e)] : [], amount: Number(c.amount) })),
    ...itv.map((i) => ({ equipmentIds: i.equipmentIds, amount: i.cost })),
  ]);
  const stats = new Map<string, { failures: number; downtime: number }>();
  for (const w of orders as unknown as WoLite[]) {
    if (!w.equipment_id || w.status === "rejete") continue;
    const x = stats.get(w.equipment_id) ?? { failures: 0, downtime: 0 };
    if (w.equipment_down && w.reported_at >= start && w.reported_at < end) x.failures += 1;
    x.downtime += downtimeHours(w, start, end);
    stats.set(w.equipment_id, x);
  }
  const ranking = equipment.map((e) => ({
    id: String(e.id), code: String(e.code), designation: String(e.designation), acquisition_value: e.acquisition_value as number | null,
    cost: alloc.byEquipment.get(String(e.id)) ?? 0, failures: stats.get(String(e.id))?.failures ?? 0, downtime: stats.get(String(e.id))?.downtime ?? 0,
  })).filter((r) => r.cost > 0 || r.failures > 0 || r.downtime > 0)
    .sort((a, b) => b.cost - a.cost || b.failures - a.failures || b.downtime - a.downtime).slice(0, 10);
  return { extra, ranking, unallocated: alloc.unallocated, valuedEquipment: Number(parc?.n ?? 0), otherCurrency: Number(parc?.other ?? 0) };
}

/**
 * Documentation technique d'une base, par modèle (fabricant + modèle) présent dans le parc :
 * nombre d'équipements, documents du modèle et documents « tous modèles » du fabricant.
 */
export async function loadModelDocs(tx: Tx, projectId: string) {
  const [models, docs] = await Promise.all([
    tx`SELECT e.manufacturer, e.model, app.model_key(e.manufacturer, e.model) AS key, app.model_key(e.manufacturer, '') AS mkey,
         count(*)::int AS n, min(e.family) AS family
       FROM equipment e WHERE e.project_id = ${projectId} AND e.archived_at IS NULL AND coalesce(btrim(e.manufacturer), '') <> ''
       GROUP BY 1, 2, 3, 4 ORDER BY lower(e.manufacturer), lower(coalesce(e.model, ''))`,
    tx`SELECT md.*, d.filename, d.size_bytes, d.mime_type FROM model_documents md JOIN documents d ON d.id = md.document_id
       WHERE md.model_key IN (SELECT app.model_key(e.manufacturer, e.model) FROM equipment e WHERE e.project_id = ${projectId}
                              UNION SELECT app.model_key(e.manufacturer, '') FROM equipment e WHERE e.project_id = ${projectId})
       ORDER BY md.doc_type, md.title`,
  ]);
  const [{ n: withoutMaker }] = await tx`SELECT count(*)::int AS n FROM equipment WHERE project_id = ${projectId} AND archived_at IS NULL
    AND coalesce(btrim(manufacturer), '') = ''` as unknown as [{ n: number }];
  return {
    models: models.map((m) => Object.assign({} as Record<string, unknown>, m, { docs: docs.filter((d) => d.model_key === m.key || d.model_key === m.mkey) as Record<string, unknown>[] })),
    withoutMaker,
  };
}

/** Documents applicables à un équipement (son modèle ou tous modèles de son fabricant). */
export async function loadEquipmentModelDocs(tx: Tx, manufacturer: string | null, model: string | null) {
  if (!manufacturer?.trim()) return [];
  return tx`SELECT md.*, d.filename FROM model_documents md JOIN documents d ON d.id = md.document_id
    WHERE md.model_key IN (app.model_key(${manufacturer}, ${model}), app.model_key(${manufacturer}, '')) ORDER BY md.doc_type, md.title`;
}

/** Tableau de bord d'une base : listes « à faire maintenant » (bornées) — équipements en panne, demandes prioritaires ouvertes, préventifs échus, ECME à étalonner, pièces sous le seuil. */
export async function loadBaseFocus(tx: Tx, projectId: string, today: string, toolDays: number) {
  const [down, urgent, pm, tools, [stock]] = await Promise.all([
    tx`SELECT e.id, e.code, e.designation, e.criticality,
         (SELECT min(w.reported_at) FROM work_orders w WHERE w.equipment_id = e.id AND w.status IN ('demande','planifie','en_cours'))::text AS since
       FROM equipment e WHERE e.project_id = ${projectId} AND e.archived_at IS NULL AND e.status = 'en_panne'
       ORDER BY array_position(ARRAY['vitale','haute','moyenne','faible'], e.criticality), e.code LIMIT 5`,
    tx`SELECT id, code, title, priority, status, reported_at::text AS reported_at FROM work_orders
       WHERE project_id = ${projectId} AND status IN ('demande','planifie','en_cours') AND priority IN ('urgente','haute')
       ORDER BY priority = 'urgente' DESC, reported_at LIMIT 5`,
    tx`SELECT mp.id, mp.label, mp.next_due_on::text AS due, e.id AS equipment_id, e.code FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id
       WHERE e.project_id = ${projectId} AND e.archived_at IS NULL AND mp.active AND mp.next_due_on < ${today}::date ORDER BY mp.next_due_on LIMIT 5`,
    tx`SELECT id, code, designation, calibration_due_on::text AS due FROM tools
       WHERE project_id = ${projectId} AND status IN ('disponible','en_etalonnage') AND calibration_due_on <= ${today}::date + ${toolDays}::int
       ORDER BY calibration_due_on LIMIT 5`,
    tx`WITH base AS (SELECT part_id, sum(quantity) AS lvl FROM stock_movements WHERE project_id = ${projectId} GROUP BY part_id)
       SELECT count(*)::int AS n FROM stock_levels sl JOIN parts p ON p.id = sl.part_id AND p.archived_at IS NULL
       LEFT JOIN base b ON b.part_id = sl.part_id WHERE sl.project_id = ${projectId} AND sl.min_qty IS NOT NULL AND coalesce(b.lvl, 0) < sl.min_qty`,
  ]);
  return { down, urgent, pm, tools, lowStock: Number(stock?.n ?? 0) };
}
