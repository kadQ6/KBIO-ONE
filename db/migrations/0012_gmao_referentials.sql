-- GMAO — référentiels d'intervention par base (projet) :
-- techniciens (taux horaire, compétences, habilitations) et heures par intervention ;
-- protocoles / checklists (préventif, curatif, contrôle qualité, installation, mise en service) instanciés sur l'intervention ;
-- ECME et outillage (étalonnages tracés, usage refusé hors validité, traçabilité par intervention).

-- ---------------------------------------------------------------------------
-- Techniciens
-- ---------------------------------------------------------------------------
CREATE TABLE gmao_technicians (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL,
  user_id      uuid REFERENCES users(id),
  full_name    text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 200),
  company      text CHECK (length(company) <= 200),
  skills       text[] NOT NULL DEFAULT '{}',
  hourly_rate  numeric(12,2) CHECK (hourly_rate >= 0),
  habilitations text CHECK (length(habilitations) <= 2000),
  habilitation_expires date,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX gmao_technicians_project_idx ON gmao_technicians(tenant_id, project_id);

CREATE TABLE intervention_workers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  technician_id uuid NOT NULL,
  hours        numeric(8,2) NOT NULL CHECK (hours > 0 AND hours <= 1000),
  notes        text CHECK (length(notes) <= 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (intervention_id, technician_id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, technician_id) REFERENCES gmao_technicians(tenant_id, id)
);

CREATE OR REPLACE FUNCTION app.intervention_worker_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM gmao_technicians WHERE id = NEW.technician_id AND project_id = app.intervention_project(NEW.intervention_id)) THEN
    RAISE EXCEPTION 'Technicien d''une autre base GMAO' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM gmao_technicians WHERE id = NEW.technician_id AND active) THEN
    RAISE EXCEPTION 'Technicien inactif' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_worker_guard BEFORE INSERT OR UPDATE ON intervention_workers FOR EACH ROW EXECUTE FUNCTION app.intervention_worker_guard();

-- ---------------------------------------------------------------------------
-- Protocoles et checklists
-- ---------------------------------------------------------------------------
CREATE TABLE gmao_protocols (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  intervention_type text NOT NULL CHECK (intervention_type IN ('installation','mes','preventive','corrective','formation','controle')),
  family       text CHECK (length(family) <= 100),
  reference    text CHECK (length(reference) <= 500),
  revision     text CHECK (length(revision) <= 30),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX gmao_protocols_project_idx ON gmao_protocols(tenant_id, project_id);

CREATE TABLE gmao_protocol_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  protocol_id  uuid NOT NULL,
  position     integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  label        text NOT NULL CHECK (length(label) BETWEEN 1 AND 300),
  kind         text NOT NULL DEFAULT 'check' CHECK (kind IN ('check','mesure')),
  unit         text CHECK (length(unit) <= 30),
  min_value    numeric(18,6),
  max_value    numeric(18,6),
  criterion_source text CHECK (length(criterion_source) <= 500),
  required     boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  CHECK ((min_value IS NULL AND max_value IS NULL) OR length(trim(coalesce(criterion_source, ''))) > 0),
  CHECK (min_value IS NULL OR max_value IS NULL OR min_value <= max_value),
  CHECK (kind = 'mesure' OR (min_value IS NULL AND max_value IS NULL)),
  FOREIGN KEY (tenant_id, protocol_id) REFERENCES gmao_protocols(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX gmao_protocol_items_idx ON gmao_protocol_items(protocol_id, position);

CREATE OR REPLACE FUNCTION app.protocol_project(p uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT project_id FROM gmao_protocols WHERE id = p $$;

-- Checklist d'une intervention : copie figée du protocole (libellés, critères) au moment de l'instanciation
CREATE TABLE intervention_checklists (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  protocol_id  uuid,
  protocol_name text NOT NULL,
  protocol_revision text,
  equipment_id uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, protocol_id) REFERENCES gmao_protocols(tenant_id, id) ON DELETE SET NULL (protocol_id),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id)
);
CREATE INDEX intervention_checklists_itv_idx ON intervention_checklists(intervention_id);

CREATE TABLE checklist_results (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  checklist_id uuid NOT NULL,
  intervention_id uuid NOT NULL,
  position     integer NOT NULL DEFAULT 0,
  label        text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('check','mesure')),
  unit         text,
  min_value    numeric(18,6),
  max_value    numeric(18,6),
  criterion_source text,
  required     boolean NOT NULL DEFAULT true,
  outcome      text CHECK (outcome IN ('ok','nok','na')),
  value        numeric(18,6),
  comment      text CHECK (length(comment) <= 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, checklist_id) REFERENCES intervention_checklists(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX checklist_results_idx ON checklist_results(checklist_id, position);

-- Résultat : critères figés ; mesure avec critère → conformité calculée (non saisissable) ; « non conforme » exige un commentaire
CREATE OR REPLACE FUNCTION app.checklist_result_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.label := OLD.label; NEW.kind := OLD.kind; NEW.unit := OLD.unit; NEW.min_value := OLD.min_value; NEW.max_value := OLD.max_value;
    NEW.criterion_source := OLD.criterion_source; NEW.required := OLD.required; NEW.position := OLD.position;
    NEW.checklist_id := OLD.checklist_id; NEW.intervention_id := OLD.intervention_id;
  END IF;
  IF NEW.kind = 'check' THEN NEW.value := NULL; END IF;
  IF NEW.kind = 'mesure' AND (NEW.min_value IS NOT NULL OR NEW.max_value IS NOT NULL) AND coalesce(NEW.outcome, '') <> 'na' THEN
    NEW.outcome := CASE WHEN NEW.value IS NULL THEN NULL
      WHEN (NEW.min_value IS NULL OR NEW.value >= NEW.min_value) AND (NEW.max_value IS NULL OR NEW.value <= NEW.max_value) THEN 'ok' ELSE 'nok' END;
  END IF;
  IF NEW.kind = 'mesure' AND NEW.outcome IN ('ok','nok') AND NEW.value IS NULL THEN
    RAISE EXCEPTION 'Valeur mesurée requise' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.outcome = 'nok' AND length(trim(coalesce(NEW.comment, ''))) = 0 AND NOT (NEW.kind = 'mesure' AND NEW.value IS NOT NULL) THEN
    RAISE EXCEPTION 'Commentaire requis pour un point non conforme' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_checklist_result_guard BEFORE INSERT OR UPDATE ON checklist_results FOR EACH ROW EXECUTE FUNCTION app.checklist_result_guard();

-- Intervention terminée/validée : points obligatoires des checklists renseignés
CREATE OR REPLACE FUNCTION app.intervention_checklist_complete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NEW.status IN ('terminee','validee') AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status)
     AND EXISTS (SELECT 1 FROM checklist_results WHERE intervention_id = NEW.id AND required AND outcome IS NULL) THEN
    RAISE EXCEPTION 'Checklist incomplète : points obligatoires non renseignés' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_intervention_checklist BEFORE UPDATE OF status ON interventions FOR EACH ROW EXECUTE FUNCTION app.intervention_checklist_complete();

-- ---------------------------------------------------------------------------
-- ECME et outillage
-- ---------------------------------------------------------------------------
CREATE TABLE tools (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id   uuid,
  code         text NOT NULL CHECK (code ~ '^[A-Z0-9._/-]{1,40}$'),
  kind         text NOT NULL DEFAULT 'ecme' CHECK (kind IN ('ecme','outil')),
  designation  text NOT NULL CHECK (length(designation) BETWEEN 1 AND 300),
  manufacturer text CHECK (length(manufacturer) <= 200),
  model        text CHECK (length(model) <= 200),
  serial_number text CHECK (length(serial_number) <= 100),
  status       text NOT NULL DEFAULT 'disponible' CHECK (status IN ('disponible','en_etalonnage','hors_service','reforme')),
  calibration_months integer CHECK (calibration_months BETWEEN 1 AND 120),
  last_calibrated_on date,
  calibration_due_on date,
  notes        text CHECK (length(notes) <= 2000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)
);
CREATE INDEX tools_project_idx ON tools(tenant_id, project_id);

CREATE TABLE tool_calibrations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tool_id      uuid NOT NULL,
  calibrated_on date NOT NULL,
  due_on       date NOT NULL,
  provider     text CHECK (length(provider) <= 200),
  certificate_ref text NOT NULL CHECK (length(certificate_ref) BETWEEN 1 AND 200),
  result       text NOT NULL CHECK (result IN ('conforme','non_conforme')),
  notes        text CHECK (length(notes) <= 2000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  CHECK (due_on > calibrated_on),
  FOREIGN KEY (tenant_id, tool_id) REFERENCES tools(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX tool_calibrations_idx ON tool_calibrations(tool_id, calibrated_on DESC);

-- Dernier étalonnage → état de l'instrument (conforme : disponible jusqu'à l'échéance ; non conforme : hors service)
CREATE OR REPLACE FUNCTION app.tool_calibration_apply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE c record; t uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.tool_id ELSE NEW.tool_id END;
BEGIN
  SELECT * INTO c FROM tool_calibrations WHERE tool_id = t ORDER BY calibrated_on DESC, created_at DESC LIMIT 1;
  IF c IS NULL THEN
    UPDATE tools SET last_calibrated_on = NULL, calibration_due_on = NULL WHERE id = t;
  ELSIF c.result = 'conforme' THEN
    UPDATE tools SET last_calibrated_on = c.calibrated_on, calibration_due_on = c.due_on,
      status = CASE WHEN status IN ('en_etalonnage','hors_service') THEN 'disponible' ELSE status END WHERE id = t;
  ELSE
    UPDATE tools SET last_calibrated_on = c.calibrated_on, calibration_due_on = NULL,
      status = CASE WHEN status = 'reforme' THEN status ELSE 'hors_service' END WHERE id = t;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_tool_calibration AFTER INSERT OR UPDATE OR DELETE ON tool_calibrations FOR EACH ROW EXECUTE FUNCTION app.tool_calibration_apply();

CREATE TABLE intervention_tools (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  tool_id      uuid NOT NULL,
  calibration_due_on date,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (intervention_id, tool_id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, tool_id) REFERENCES tools(tenant_id, id)
);
CREATE INDEX intervention_tools_tool_idx ON intervention_tools(tool_id);

-- Usage : outil utilisable ; ECME étalonné et valide à la date de l'intervention (échéance figée pour traçabilité)
CREATE OR REPLACE FUNCTION app.intervention_tool_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE t record; d date;
BEGIN
  SELECT * INTO t FROM tools WHERE id = NEW.tool_id;
  SELECT coalesce(ended_on, started_on) INTO d FROM interventions WHERE id = NEW.intervention_id;
  IF t.status IN ('hors_service','reforme','en_etalonnage') THEN
    RAISE EXCEPTION 'Instrument indisponible (%)', t.status USING ERRCODE = 'check_violation';
  END IF;
  IF t.kind = 'ecme' AND (t.calibration_due_on IS NULL OR t.calibration_due_on < d) THEN
    RAISE EXCEPTION 'ECME hors validité d''étalonnage à la date de l''intervention' USING ERRCODE = 'check_violation';
  END IF;
  NEW.calibration_due_on := t.calibration_due_on;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_intervention_tool_guard BEFORE INSERT ON intervention_tools FOR EACH ROW EXECUTE FUNCTION app.intervention_tool_guard();

-- ---------------------------------------------------------------------------
-- Verrouillage après validation, triggers standards, RLS
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['intervention_workers','intervention_checklists','checklist_results','intervention_tools'] LOOP
    EXECUTE format('CREATE TRIGGER trg_child_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app.intervention_child_guard()', t);
  END LOOP;
END $$;

SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY[
  'gmao_technicians','intervention_workers','gmao_protocols','gmao_protocol_items','intervention_checklists','checklist_results',
  'tools','tool_calibrations','intervention_tools'
]) AS t;

DO $$
DECLARE r record;
  itv_rd text := 'app.project_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_read()';
  itv_wr text := 'app.project_write_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_write()';
  tool_rd text := 'app.tenant_ok(tenant_id) AND app.bio_read() AND (project_id IS NULL OR app.project_ok(tenant_id, project_id))';
  tool_wr text := 'app.tenant_ok(tenant_id) AND app.bio_write() AND (project_id IS NULL OR app.project_write_ok(tenant_id, project_id))';
  tool_of text := 'EXISTS (SELECT 1 FROM tools t WHERE t.id = tool_id)';
  tool_wof text := 'EXISTS (SELECT 1 FROM tools t WHERE t.id = tool_id AND (t.project_id IS NULL OR app.project_write_ok(t.tenant_id, t.project_id)))';
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('gmao_technicians',  'app.project_ok(tenant_id, project_id) AND app.bio_read()', 'app.project_manage_ok(tenant_id, project_id)', true),
    ('gmao_protocols',    'app.project_ok(tenant_id, project_id) AND app.bio_read()', 'app.project_manage_ok(tenant_id, project_id)', true),
    ('gmao_protocol_items', 'app.project_ok(tenant_id, app.protocol_project(protocol_id)) AND app.bio_read()', 'app.project_manage_ok(tenant_id, app.protocol_project(protocol_id))', true),
    ('intervention_workers', itv_rd, itv_wr, true),
    ('intervention_checklists', itv_rd, itv_wr, true),
    ('checklist_results', itv_rd, itv_wr, false),
    ('intervention_tools', itv_rd, itv_wr, true),
    ('tools', tool_rd, tool_wr, false),
    ('tool_calibrations', 'app.tenant_ok(tenant_id) AND app.bio_read() AND ' || tool_of, 'app.tenant_ok(tenant_id) AND app.bio_write() AND ' || tool_wof, true)
  ) AS v(tbl, rd, wr, del) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE%s ON %I TO app_authenticated', CASE WHEN r.del THEN ', DELETE' ELSE '' END, r.tbl);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (%s)', r.tbl || '_select', r.tbl, r.rd);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (%s)', r.tbl || '_insert', r.tbl, r.wr);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (%s) WITH CHECK (%s)', r.tbl || '_update', r.tbl, r.wr, r.wr);
    IF r.del THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_authenticated USING (%s)', r.tbl || '_delete', r.tbl, r.wr);
    END IF;
  END LOOP;
END $$;
-- checklist_results : suppression via la checklist (cascade)
