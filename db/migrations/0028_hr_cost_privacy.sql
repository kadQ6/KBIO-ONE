-- Confidentialité des salaires (audit 2026-12-10) : le coût RH agrégé par projet et par mois permettait à un chef de projet
-- de retrouver le coût mensuel d'une personne seule affectée (montant ÷ %). Les montants ne sont plus renvoyés qu'aux rôles
-- RH habilités (admin, direction, finance) ; les autres reçoivent uniquement la charge en mois-ETP (devise, montant et
-- affectations sans coût masqués).
DROP FUNCTION app.project_hr_costs(uuid[]);
CREATE FUNCTION app.project_hr_costs(p_projects uuid[])
RETURNS TABLE (project_id uuid, month date, currency char(3), counted boolean, amount numeric, unpriced integer, fte numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  WITH me AS MATERIALIZED (SELECT app.hr_admin() AS adm, app.hr_read() AS rd),
  a AS (
    SELECT a.project_id, a.month, p.count_in_finance AS counted, a.percent, r.currency,
      (r.gross_salary + r.employer_charges + r.other_costs) * a.percent / 100 AS cost
    FROM hr_allocations a
    JOIN projects pr ON pr.id = a.project_id
    JOIN hr_people p ON p.id = a.person_id
    LEFT JOIN LATERAL (SELECT * FROM hr_cost_rates c WHERE c.person_id = a.person_id AND c.effective_from <= a.month
      ORDER BY c.effective_from DESC LIMIT 1) r ON true
    WHERE a.project_id = ANY(p_projects) AND (SELECT rd FROM me) AND app.project_ok(pr.tenant_id, a.project_id))
  SELECT a.project_id, a.month, CASE WHEN me.adm THEN a.currency END, a.counted,
    CASE WHEN me.adm THEN coalesce(sum(a.cost), 0) ELSE 0 END::numeric(18,2),
    CASE WHEN me.adm THEN count(*) FILTER (WHERE a.currency IS NULL) ELSE 0 END::int,
    (sum(a.percent) / 100)::numeric(10,2)
  FROM a CROSS JOIN me
  GROUP BY a.project_id, a.month, CASE WHEN me.adm THEN a.currency END, a.counted, me.adm
$$;
REVOKE ALL ON FUNCTION app.project_hr_costs(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_hr_costs(uuid[]) TO app_authenticated;
