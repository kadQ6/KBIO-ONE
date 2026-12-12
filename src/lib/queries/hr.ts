import "server-only";
import type { Tx } from "@/lib/db";
import { projectHrCost, type HrCostRow, type HrProjectCost } from "@/lib/domain/hr";
import type { FxRate } from "@/lib/domain/money";
import { serverToday } from "@/lib/time/server";

/** Coût RH agrégé (fonction sécurisée : aucun salaire individuel exposé) converti en devise de chaque projet. */
export async function loadHrCosts(tx: Tx, projects: { id: string; currency: string }[]): Promise<Map<string, HrProjectCost>> {
  const out = new Map<string, HrProjectCost>();
  if (projects.length === 0) return out;
  const rows = await tx<(HrCostRow & { project_id: string })[]>`SELECT project_id, to_char(month, 'YYYY-MM-DD') AS month, currency, counted,
    amount::text AS amount, unpriced, fte::text AS fte FROM app.project_hr_costs(${projects.map((p) => p.id)}::uuid[])`;
  const ccys = [...new Set([...rows.map((r) => r.currency).filter(Boolean), ...projects.map((p) => p.currency)])] as string[];
  const rates = ccys.length > 1 ? await tx<FxRate[]>`SELECT base_currency, quote_currency, rate::text AS rate, rate_date::text AS rate_date, source FROM fx_rates
    WHERE base_currency = ANY(${ccys}) AND quote_currency = ANY(${ccys})` : [];
  const today = await serverToday();
  for (const p of projects) out.set(p.id, projectHrCost(rows.filter((r) => r.project_id === p.id), p.currency, rates, today));
  return out;
}

/** Personnes RH (fiche sans salaire) + charge du mois et, pour les rôles habilités, coût mensuel en vigueur. */
export async function loadPeople(tx: Tx, opts: { archived: boolean; q: string | null; month: string; costs: boolean }) {
  const like = opts.q ? `%${opts.q}%` : null;
  return tx`SELECT p.*, le.code AS entity_code, le.name AS entity_name, o.name AS org_name,
      (SELECT coalesce(sum(percent), 0)::text FROM hr_allocations a WHERE a.person_id = p.id AND a.month = ${opts.month}) AS month_load,
      (SELECT string_agg(DISTINCT pr.code, ', ') FROM hr_allocations a JOIN projects pr ON pr.id = a.project_id WHERE a.person_id = p.id AND a.month = ${opts.month}) AS month_projects,
        (SELECT coalesce(json_agg(json_build_object('start_on', a.start_on::text, 'end_on', a.end_on::text, 'kind', a.kind) ORDER BY a.start_on), '[]') FROM hr_absences a
        WHERE a.person_id = p.id AND a.end_on >= ${opts.month}::date AND a.start_on < (${opts.month}::date + interval '1 month')) AS absences,
      (SELECT coalesce(json_agg(json_build_object('start_on', m.start_on::text, 'end_on', m.end_on::text, 'status', m.status, 'destination', m.destination) ORDER BY m.start_on), '[]') FROM hr_missions m
        WHERE m.person_id = p.id AND m.status <> 'annulee' AND m.end_on >= ${opts.month}::date AND m.start_on < (${opts.month}::date + interval '1 month')) AS missions,
      ${opts.costs ? tx`(SELECT json_build_object('currency', r.currency, 'total', (r.gross_salary + r.employer_charges + r.other_costs)::text)
        FROM hr_cost_rates r WHERE r.person_id = p.id AND r.effective_from <= ${opts.month} ORDER BY r.effective_from DESC LIMIT 1)` : tx`NULL::json`} AS cost
    FROM hr_people p LEFT JOIN legal_entities le ON le.id = p.employer_entity_id LEFT JOIN organizations o ON o.id = p.employer_org_id
    WHERE ${opts.archived ? tx`p.archived_at IS NOT NULL` : tx`p.archived_at IS NULL`}
      AND ${like ? tx`(p.full_name ILIKE ${like} OR p.job_title ILIKE ${like} OR o.name ILIKE ${like} OR le.name ILIKE ${like}
        OR EXISTS (SELECT 1 FROM unnest(p.skills || p.languages) s WHERE s ILIKE ${like}))` : tx`true`}
    ORDER BY p.full_name LIMIT 500`;
}

/** Fiche personne : affectations visibles, coûts (si habilité), notes de frais rattachées (sous RLS finance). */
export async function loadPerson(tx: Tx, id: string, costs: boolean) {
  const [person] = await tx`SELECT p.*, le.code AS entity_code, le.name AS entity_name, o.name AS org_name, u.full_name AS user_name
    FROM hr_people p LEFT JOIN legal_entities le ON le.id = p.employer_entity_id LEFT JOIN organizations o ON o.id = p.employer_org_id
    LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ${id}`;
  if (!person) return null;
  const allocations = await tx`SELECT a.*, to_char(a.month, 'YYYY-MM-DD') AS month, a.percent::text AS percent, pr.code AS project_code, pr.title AS project_title,
      pr.currency AS project_currency, app.project_manage_ok(a.tenant_id, a.project_id) AS manage
    FROM hr_allocations a JOIN projects pr ON pr.id = a.project_id WHERE a.person_id = ${id} ORDER BY a.month DESC, pr.code`;
  const rates = costs ? await tx`SELECT r.*, to_char(r.effective_from, 'YYYY-MM-DD') AS effective_from, r.gross_salary::text AS gross_salary,
      r.employer_charges::text AS employer_charges, r.other_costs::text AS other_costs FROM hr_cost_rates r WHERE r.person_id = ${id} ORDER BY r.effective_from DESC` : [];
  const expenses = await tx`SELECT e.id, e.project_id, e.spent_on, e.label, e.category, e.status, e.currency, e.amount_ttc::text AS amount_ttc,
      ((e.amount_ttc - e.tax_amount) * e.fx_rate)::numeric(18,2)::text AS amount_project, pr.code AS project_code, pr.currency AS project_currency
    FROM expenses e JOIN projects pr ON pr.id = e.project_id
    WHERE e.person_id = ${id} OR (e.person_id IS NULL AND ${person.user_id as string | null}::uuid IS NOT NULL AND e.employee_id = ${person.user_id as string | null}::uuid)
    ORDER BY e.spent_on DESC LIMIT 500`;
  const absences = await tx`SELECT a.*, a.start_on::text AS start_on, a.end_on::text AS end_on FROM hr_absences a WHERE a.person_id = ${id} ORDER BY a.start_on DESC LIMIT 200`;
  const missions = await tx`SELECT m.*, m.start_on::text AS start_on, m.end_on::text AS end_on, pr.code AS project_code FROM hr_missions m
    LEFT JOIN projects pr ON pr.id = m.project_id WHERE m.person_id = ${id} ORDER BY m.start_on DESC LIMIT 200`;
  return { person, allocations, rates, expenses, absences, missions };
}

/** Bilan par projet et par personne (rôles RH) : jours-mois affectés, coût en devise du coût, notes de frais approuvées en devise projet. */
export async function loadHrBalance(tx: Tx, from: string, to: string) {
  return tx`WITH a AS (
      SELECT a.project_id, a.person_id, a.month, a.percent, r.currency, (r.gross_salary + r.employer_charges + r.other_costs) * a.percent / 100 AS cost
      FROM hr_allocations a LEFT JOIN LATERAL (SELECT * FROM hr_cost_rates c WHERE c.person_id = a.person_id AND c.effective_from <= a.month
        ORDER BY c.effective_from DESC LIMIT 1) r ON true
      WHERE a.month BETWEEN ${from} AND ${to})
    SELECT pr.id AS project_id, pr.code AS project_code, pr.title AS project_title, pr.currency AS project_currency, p.id AS person_id, p.full_name, p.count_in_finance,
      (sum(a.percent) / 100)::numeric(10,2)::text AS fte_months, a.currency, coalesce(sum(a.cost), 0)::numeric(18,2)::text AS cost,
      count(*) FILTER (WHERE a.currency IS NULL)::int AS unpriced,
      -- Notes de frais : une seule fois par projet × personne (sur la première ligne de devise de coût), jamais répétées
      CASE WHEN row_number() OVER (PARTITION BY pr.id, p.id ORDER BY a.currency NULLS LAST) = 1 THEN
      (SELECT coalesce(sum((e.amount_ttc - e.tax_amount) * e.fx_rate), 0)::numeric(18,2)::text FROM expenses e
        WHERE e.project_id = pr.id AND e.status IN ('approuvee','remboursee') AND e.spent_on BETWEEN ${from} AND (${to}::date + interval '1 month' - interval '1 day')::date
          AND (e.person_id = p.id OR (e.person_id IS NULL AND p.user_id IS NOT NULL AND e.employee_id = p.user_id))) ELSE '0.00' END AS expenses
    FROM a JOIN projects pr ON pr.id = a.project_id JOIN hr_people p ON p.id = a.person_id
    GROUP BY pr.id, p.id, a.currency ORDER BY pr.code, p.full_name`;
}

/** Missions en cours et à venir (tous projets visibles), hors annulées. */
export async function loadMissions(tx: Tx, today: string) {
  return tx`SELECT m.*, m.start_on::text AS start_on, m.end_on::text AS end_on, p.full_name, pr.code AS project_code
    FROM hr_missions m JOIN hr_people p ON p.id = m.person_id LEFT JOIN projects pr ON pr.id = m.project_id
    WHERE m.end_on >= ${today} AND m.status <> 'annulee' ORDER BY m.start_on, p.full_name LIMIT 300`;
}
