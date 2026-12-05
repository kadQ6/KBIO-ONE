-- Équipes : compétences, indisponibilités (motif non sensible : aucun motif médical), missions et déplacements.
-- Lecture : rôles RH et chefs de projet (aucune donnée salariale) ; techniciens : aucun accès.

ALTER TABLE hr_people ADD COLUMN skills text[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) <= 50);
ALTER TABLE hr_people ADD COLUMN languages text[] NOT NULL DEFAULT '{}' CHECK (cardinality(languages) <= 20);
CREATE INDEX hr_people_skills_idx ON hr_people USING gin(skills);

CREATE TABLE hr_absences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  person_id   uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('conges','formation','indisponible','autre')),
  start_on    date NOT NULL,
  end_on      date NOT NULL,
  note        text CHECK (length(note) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  CONSTRAINT hr_absences_dates CHECK (end_on >= start_on),
  FOREIGN KEY (tenant_id, person_id) REFERENCES hr_people(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX hr_absences_person_idx ON hr_absences(person_id, start_on);

CREATE TABLE hr_missions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  person_id   uuid NOT NULL,
  project_id  uuid,
  purpose     text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 300),
  destination text NOT NULL CHECK (length(btrim(destination)) BETWEEN 1 AND 200),
  country     char(2) CHECK (country ~ '^[A-Z]{2}$'),
  start_on    date NOT NULL,
  end_on      date NOT NULL,
  status      text NOT NULL DEFAULT 'prevue' CHECK (status IN ('prevue','confirmee','terminee','annulee')),
  transport   text CHECK (length(transport) <= 500),
  lodging     text CHECK (length(lodging) <= 500),
  notes       text CHECK (length(notes) <= 2000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  CONSTRAINT hr_missions_dates CHECK (end_on >= start_on),
  FOREIGN KEY (tenant_id, person_id) REFERENCES hr_people(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE SET NULL (project_id)
);
CREATE INDEX hr_missions_person_idx ON hr_missions(person_id, start_on);
CREATE INDEX hr_missions_project_idx ON hr_missions(project_id) WHERE project_id IS NOT NULL;

-- Une personne ne peut pas être en deux missions actives en même temps (contrôle hors périmètre RLS de l'auteur)
CREATE OR REPLACE FUNCTION app.hr_mission_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NEW.status <> 'annulee' AND EXISTS (
    SELECT 1 FROM hr_missions m WHERE m.person_id = NEW.person_id AND m.id <> NEW.id AND m.status <> 'annulee'
      AND daterange(m.start_on, m.end_on, '[]') && daterange(NEW.start_on, NEW.end_on, '[]')) THEN
    RAISE EXCEPTION 'Mission en chevauchement pour cette personne' USING ERRCODE = 'check_violation', CONSTRAINT = 'hr_mission_overlap';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_hr_mission_guard BEFORE INSERT OR UPDATE ON hr_missions FOR EACH ROW EXECUTE FUNCTION app.hr_mission_guard();

SELECT app.install_standard_triggers('hr_absences'::regclass);
SELECT app.install_standard_triggers('hr_missions'::regclass);
ALTER TABLE hr_absences ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_missions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON hr_absences, hr_missions TO app_authenticated;

-- Indisponibilités : visibles des rôles RH et chefs de projet (planification), gérées par admin / direction / finance
CREATE POLICY hr_absences_select ON hr_absences FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.hr_read() AND EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id));
CREATE POLICY hr_absences_write ON hr_absences FOR ALL TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.hr_admin() AND EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.hr_admin() AND EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id));

-- Missions : lecture rôles RH et chefs de projet ; écriture RH, ou chef de projet pour une mission de son projet
CREATE POLICY hr_missions_select ON hr_missions FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.hr_read() AND EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id));
CREATE POLICY hr_missions_write ON hr_missions FOR ALL TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id) AND (
    (app.hr_admin() AND (project_id IS NULL OR app.project_ok(tenant_id, project_id)))
    OR (app.has_role('chef_projet') AND project_id IS NOT NULL AND app.project_manage_ok(tenant_id, project_id))))
  WITH CHECK (app.tenant_ok(tenant_id) AND EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id) AND (
    (app.hr_admin() AND (project_id IS NULL OR app.project_ok(tenant_id, project_id)))
    OR (app.has_role('chef_projet') AND project_id IS NOT NULL AND app.project_manage_ok(tenant_id, project_id))));
