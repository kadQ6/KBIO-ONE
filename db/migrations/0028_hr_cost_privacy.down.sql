DROP FUNCTION app.project_hr_costs(uuid[]);
CREATE FUNCTION app.project_hr_costs(p_projects uuid[])
RETURNS TABLE (project_id uuid, month date, currency char(3), counted boolean, amount numeric, unpriced integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT a.project_id, a.month, r.currency, p.count_in_finance,
    coalesce(sum((r.gross_salary + r.employer_charges + r.other_costs) * a.percent / 100), 0)::numeric(18,2),
    count(*) FILTER (WHERE r.currency IS NULL)::int
  FROM hr_allocations a
  JOIN projects pr ON pr.id = a.project_id
  JOIN hr_people p ON p.id = a.person_id
  LEFT JOIN LATERAL (SELECT * FROM hr_cost_rates c WHERE c.person_id = a.person_id AND c.effective_from <= a.month
    ORDER BY c.effective_from DESC LIMIT 1) r ON true
  WHERE a.project_id = ANY(p_projects) AND app.hr_read() AND app.project_ok(pr.tenant_id, a.project_id)
  GROUP BY a.project_id, a.month, r.currency, p.count_in_finance
$$;
REVOKE ALL ON FUNCTION app.project_hr_costs(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_hr_costs(uuid[]) TO app_authenticated;
