DROP FUNCTION IF EXISTS app.project_hr_costs(uuid[]);
ALTER TABLE expenses DROP COLUMN IF EXISTS person_id;
DROP TABLE IF EXISTS hr_allocations;
DROP TABLE IF EXISTS hr_cost_rates;
DROP TABLE IF EXISTS hr_people;
DROP FUNCTION IF EXISTS app.hr_allocation_guard();
DROP FUNCTION IF EXISTS app.hr_read();
DROP FUNCTION IF EXISTS app.hr_admin();
