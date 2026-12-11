ALTER TABLE projects DROP COLUMN nature_data, DROP COLUMN template_config;
UPDATE projects SET project_type = 'installation' WHERE project_type = 'pre_installation';
UPDATE opportunities SET project_type = 'installation' WHERE project_type = 'pre_installation';
ALTER TABLE projects DROP CONSTRAINT projects_project_type_check;
ALTER TABLE projects ADD CONSTRAINT projects_project_type_check
  CHECK (project_type IN ('ingenierie','installation','oxygene','maintenance','vente','audit','conseil','autre'));
ALTER TABLE opportunities DROP CONSTRAINT opportunities_project_type_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_project_type_check
  CHECK (project_type IN ('ingenierie','installation','oxygene','maintenance','vente','audit','conseil','autre'));
