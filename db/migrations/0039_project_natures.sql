-- Modèles de projet par nature : type « avant installation », personnalisation du modèle
-- (phases, indicateurs, documents, champs ajoutés) et données propres à la nature.
ALTER TABLE projects DROP CONSTRAINT projects_project_type_check;
ALTER TABLE projects ADD CONSTRAINT projects_project_type_check
  CHECK (project_type IN ('ingenierie','installation','pre_installation','oxygene','maintenance','vente','audit','conseil','autre'));
ALTER TABLE opportunities DROP CONSTRAINT opportunities_project_type_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_project_type_check
  CHECK (project_type IN ('ingenierie','installation','pre_installation','oxygene','maintenance','vente','audit','conseil','autre'));

ALTER TABLE projects
  ADD COLUMN template_config jsonb NOT NULL DEFAULT '{}'::jsonb
    CONSTRAINT projects_template_config_check CHECK (jsonb_typeof(template_config) = 'object' AND octet_length(template_config::text) <= 20000),
  ADD COLUMN nature_data jsonb NOT NULL DEFAULT '{}'::jsonb
    CONSTRAINT projects_nature_data_check CHECK (jsonb_typeof(nature_data) = 'object' AND octet_length(nature_data::text) <= 50000);
