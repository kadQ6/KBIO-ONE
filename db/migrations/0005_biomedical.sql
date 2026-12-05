-- Lot 4 : biomédical — parc, plans de maintenance, stock, interventions terrain, réserves liées, PV versionnés.
-- Une intervention appartient toujours à un projet (la maintenance est un type de projet) : le périmètre projet
-- s'applique donc au terrain. Les équipements sont indépendants des projets (liaison N:M).

CREATE OR REPLACE FUNCTION app.bio_read() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT app.has_role('admin', 'direction', 'chef_projet', 'technicien', 'lecture') $$;
CREATE OR REPLACE FUNCTION app.bio_write() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT app.has_role('admin', 'direction', 'chef_projet', 'technicien') $$;

CREATE SEQUENCE app.equipment_code_seq;
CREATE SEQUENCE app.intervention_code_seq;
GRANT USAGE ON SEQUENCE app.equipment_code_seq, app.intervention_code_seq TO app_authenticated;

-- ---------------------------------------------------------------------------
-- Parc
-- ---------------------------------------------------------------------------
CREATE TABLE equipment (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        text NOT NULL CHECK (code ~ '^[A-Za-z0-9._/-]{1,40}$'),
  designation text NOT NULL CHECK (length(designation) BETWEEN 1 AND 300),
  family      text CHECK (length(family) <= 100),
  manufacturer text CHECK (length(manufacturer) <= 200),
  model       text CHECK (length(model) <= 200),
  serial_number text CHECK (length(serial_number) <= 100),
  organization_id uuid,
  site_id     uuid,
  location_id uuid,
  status      text NOT NULL DEFAULT 'en_service' CHECK (status IN ('en_service','en_panne','en_maintenance','en_stock','hors_service','reforme')),
  criticality text NOT NULL DEFAULT 'moyenne' CHECK (criticality IN ('faible','moyenne','haute','vitale')),
  commissioned_on date,
  warranty_end date,
  notes       text,
  source      jsonb,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(code) || ' ' || app.norm(designation) || ' ' || app.norm(family) || ' ' ||
                app.norm(manufacturer) || ' ' || app.norm(model) || ' ' || app.norm(serial_number))) STORED,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES locations(tenant_id, id)
);
-- Doublon : même fabricant + modèle + n° de série
CREATE UNIQUE INDEX equipment_serial_uq ON equipment (tenant_id, app.norm(manufacturer), app.norm(model), app.norm(serial_number))
  WHERE serial_number IS NOT NULL AND archived_at IS NULL;
CREATE INDEX equipment_site_idx ON equipment(tenant_id, site_id);
CREATE INDEX equipment_search_idx ON equipment USING gin(search);

CREATE OR REPLACE FUNCTION app.equipment_code() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS NULL OR NEW.code = '' THEN
    NEW.code := 'EQ-' || lpad(nextval('app.equipment_code_seq')::text, 6, '0');
  END IF;
  NEW.code := upper(NEW.code);
  IF NEW.location_id IS NOT NULL AND NEW.site_id IS DISTINCT FROM (SELECT site_id FROM locations WHERE id = NEW.location_id) THEN
    RAISE EXCEPTION 'Emplacement hors du site' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_equipment_code BEFORE INSERT OR UPDATE ON equipment FOR EACH ROW EXECUTE FUNCTION app.equipment_code();

CREATE TABLE project_equipment (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  equipment_id uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id) DEFAULT app.current_user_id(),
  PRIMARY KEY (project_id, equipment_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE equipment_documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL,
  document_id uuid NOT NULL,
  caption     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (equipment_id, document_id),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Maintenance préventive
-- ---------------------------------------------------------------------------
CREATE TABLE maintenance_plans (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL,
  project_id  uuid,
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 300),
  periodicity_months integer NOT NULL CHECK (periodicity_months BETWEEN 1 AND 120),
  last_done_on date,
  next_due_on date NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)
);
CREATE INDEX maintenance_due_idx ON maintenance_plans(tenant_id, next_due_on) WHERE active;

-- ---------------------------------------------------------------------------
-- Pièces et stock (mouvements immuables ; correction = mouvement inverse)
-- ---------------------------------------------------------------------------
CREATE TABLE parts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reference   text NOT NULL CHECK (length(reference) BETWEEN 1 AND 100),
  designation text NOT NULL CHECK (length(designation) BETWEEN 1 AND 300),
  unit        text CHECK (length(unit) <= 30),
  min_qty     numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reference)
);

-- ---------------------------------------------------------------------------
-- Interventions (fiche universelle)
-- ---------------------------------------------------------------------------
CREATE TABLE interventions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        text NOT NULL DEFAULT '',
  project_id  uuid NOT NULL,
  site_id     uuid,
  types       text[] NOT NULL CHECK (cardinality(types) >= 1 AND types <@ ARRAY['installation','mes','preventive','corrective','formation','controle']),
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  started_on  date NOT NULL,
  ended_on    date,
  lead_id     uuid REFERENCES users(id),
  co_workers  text,
  work_done   text,
  result      text CHECK (result IN ('conforme','conforme_reserves','non_conforme')),
  recommendations text,
  duration_hours numeric(8,2) CHECK (duration_hours >= 0),
  downtime_hours numeric(8,2) CHECK (downtime_hours >= 0),
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','terminee','validee','annulee')),
  validated_by uuid REFERENCES users(id),
  validated_at timestamptz,
  authorization_status text NOT NULL DEFAULT 'non_demandee' CHECK (authorization_status IN ('non_demandee','autorisee','refusee')),
  authorized_by uuid REFERENCES users(id),
  authorized_at timestamptz,
  authorization_note text,
  client_signatory text,
  client_uuid uuid,
  payload_hash text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(code) || ' ' || app.norm(title) || ' ' || app.norm(work_done))) STORED,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, client_uuid),
  CHECK (ended_on IS NULL OR ended_on >= started_on),
  CHECK (status = 'brouillon' OR status = 'annulee' OR result IS NOT NULL),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id)
);
CREATE INDEX interventions_project_idx ON interventions(tenant_id, project_id, started_on DESC);
CREATE INDEX interventions_status_idx ON interventions(tenant_id, status);
CREATE INDEX interventions_search_idx ON interventions USING gin(search);

CREATE TABLE intervention_equipment (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  equipment_id uuid NOT NULL,
  result      text CHECK (result IN ('conforme','conforme_reserves','non_conforme')),
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (intervention_id, equipment_id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id)
);
CREATE INDEX intervention_equipment_eq_idx ON intervention_equipment(tenant_id, equipment_id);

-- Mesures : critère (min/max) uniquement avec sa source documentaire — jamais de seuil inventé.
CREATE TABLE measurements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  equipment_id uuid,
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  value       numeric(18,6) NOT NULL,
  unit        text CHECK (length(unit) <= 30),
  min_value   numeric(18,6),
  max_value   numeric(18,6),
  criterion_source text,
  compliant   boolean GENERATED ALWAYS AS (CASE WHEN min_value IS NULL AND max_value IS NULL THEN NULL
                ELSE (min_value IS NULL OR value >= min_value) AND (max_value IS NULL OR value <= max_value) END) STORED,
  measured_at timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  CHECK ((min_value IS NULL AND max_value IS NULL) OR length(trim(coalesce(criterion_source, ''))) > 0),
  CHECK (min_value IS NULL OR max_value IS NULL OR min_value <= max_value),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id)
);

CREATE TABLE training_attendees (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  full_name   text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 200),
  job_title   text,
  organization text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE
);

-- Signatures : image PNG (data URL) + empreinte ; immuables.
CREATE TABLE signatures (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  signer_name text NOT NULL CHECK (length(signer_name) BETWEEN 1 AND 200),
  signer_role text NOT NULL CHECK (signer_role IN ('intervenant','client','formateur','participant')),
  image_png   text NOT NULL CHECK (image_png LIKE 'data:image/png;base64,%' AND length(image_png) <= 300000),
  sha256      char(64) NOT NULL,
  signed_at   timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE intervention_photos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  document_id uuid NOT NULL,
  caption     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (intervention_id, document_id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);

-- PV / rapports générés : versions successives, jamais écrasées.
CREATE TABLE intervention_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  report_no   integer NOT NULL CHECK (report_no >= 1),
  document_id uuid NOT NULL,
  intervention_status text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (intervention_id, report_no),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);

CREATE TABLE stock_movements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  part_id     uuid NOT NULL,
  moved_on    date NOT NULL DEFAULT current_date,
  kind        text NOT NULL CHECK (kind IN ('entree','sortie','ajustement')),
  quantity    numeric(14,3) NOT NULL CHECK (quantity <> 0),
  intervention_id uuid,
  project_id  uuid,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  CHECK ((kind = 'entree' AND quantity > 0) OR (kind = 'sortie' AND quantity < 0) OR kind = 'ajustement'),
  FOREIGN KEY (tenant_id, part_id) REFERENCES parts(tenant_id, id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)
);
CREATE INDEX stock_movements_part_idx ON stock_movements(tenant_id, part_id);

-- Réserves rattachables à une intervention et/ou un équipement
ALTER TABLE reservations ADD COLUMN intervention_id uuid, ADD COLUMN equipment_id uuid,
  ADD FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id),
  ADD FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id);
CREATE INDEX reservations_equipment_idx ON reservations(tenant_id, equipment_id) WHERE status <> 'levee';

-- ---------------------------------------------------------------------------
-- Règles
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.intervention_project(i uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT project_id FROM interventions WHERE id = i $$;
CREATE OR REPLACE FUNCTION app.intervention_status(i uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT status FROM interventions WHERE id = i $$;

-- Réserves bloquantes ouvertes liées à l'intervention ou à l'un de ses équipements (tous projets confondus)
CREATE OR REPLACE FUNCTION app.blocking_reservations(i uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT count(*)::int FROM reservations r
  WHERE r.is_blocking AND r.status <> 'levee'
    AND (r.intervention_id = i OR r.equipment_id IN (SELECT equipment_id FROM intervention_equipment WHERE intervention_id = i))
$$;
GRANT EXECUTE ON FUNCTION app.blocking_reservations(uuid) TO app_authenticated;

CREATE OR REPLACE FUNCTION app.intervention_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  frozen text[] := ARRAY['authorization_status','authorized_by','authorized_at','authorization_note','client_signatory','updated_at','version','search'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('brouillon','terminee') THEN
      RAISE EXCEPTION 'Transition d''intervention interdite' USING ERRCODE = 'check_violation';
    END IF;
    NEW.code := 'INT-' || to_char(NEW.started_on, 'YYYY') || '-' || lpad(nextval('app.intervention_code_seq')::text, 5, '0');
    NEW.validated_by := NULL; NEW.validated_at := NULL;
    NEW.authorization_status := 'non_demandee'; NEW.authorized_by := NULL; NEW.authorized_at := NULL;
    IF NEW.status = 'terminee' AND NEW.ended_on IS NULL THEN NEW.ended_on := NEW.started_on; END IF;
    RETURN NEW;
  END IF;

  NEW.code := OLD.code; NEW.client_uuid := OLD.client_uuid; NEW.project_id := OLD.project_id;
  IF OLD.status = 'annulee' THEN
    RAISE EXCEPTION 'Intervention validée : non modifiable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'validee' THEN
    IF (to_jsonb(NEW) - frozen) IS DISTINCT FROM (to_jsonb(OLD) - frozen) THEN
      RAISE EXCEPTION 'Intervention validée : non modifiable' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NEW.authorization_status IS DISTINCT FROM OLD.authorization_status THEN
      RAISE EXCEPTION 'Autorisation impossible : intervention non validée' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
      (OLD.status = 'brouillon' AND NEW.status IN ('terminee','annulee')) OR
      (OLD.status = 'terminee' AND NEW.status IN ('brouillon','validee','annulee'))) THEN
      RAISE EXCEPTION 'Transition d''intervention interdite' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'terminee' AND NEW.ended_on IS NULL THEN NEW.ended_on := NEW.started_on; END IF;
    NEW.validated_by := OLD.validated_by; NEW.validated_at := OLD.validated_at;
    IF NEW.status = 'validee' THEN
      -- Validation qualité : séparée du résultat technique, réservée aux personnes habilitées
      IF NOT app.project_manage_ok(NEW.tenant_id, NEW.project_id) THEN
        RAISE EXCEPTION 'Validation réservée aux personnes habilitées' USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.validated_by := app.current_user_id(); NEW.validated_at := now();
    END IF;
  END IF;

  -- Autorisation d'exploitation clinique : distincte de la validation, bloquée par toute réserve bloquante ouverte
  IF NEW.authorization_status IS DISTINCT FROM OLD.authorization_status THEN
    IF NOT app.project_manage_ok(NEW.tenant_id, NEW.project_id) THEN
      RAISE EXCEPTION 'Autorisation réservée aux personnes habilitées' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.authorization_status = 'autorisee' THEN
      IF NEW.result = 'non_conforme' THEN
        RAISE EXCEPTION 'Autorisation impossible : résultat non conforme' USING ERRCODE = 'check_violation';
      END IF;
      IF app.blocking_reservations(NEW.id) > 0 THEN
        RAISE EXCEPTION 'Autorisation impossible : réserve bloquante ouverte' USING ERRCODE = 'check_violation';
      END IF;
      IF length(trim(coalesce(NEW.client_signatory, ''))) = 0 THEN
        RAISE EXCEPTION 'Autorisation : signataire client requis' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NEW.authorization_status = 'non_demandee' THEN
      RAISE EXCEPTION 'Transition d''intervention interdite' USING ERRCODE = 'check_violation';
    END IF;
    NEW.authorized_by := app.current_user_id(); NEW.authorized_at := now();
  ELSE
    NEW.authorized_by := OLD.authorized_by; NEW.authorized_at := OLD.authorized_at;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_intervention_guard BEFORE INSERT OR UPDATE ON interventions FOR EACH ROW EXECUTE FUNCTION app.intervention_guard();

-- Préventif validé : mise à jour des plans des équipements concernés
CREATE OR REPLACE FUNCTION app.intervention_plans() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE d date := coalesce(NEW.ended_on, NEW.started_on);
BEGIN
  IF NEW.status = 'validee' AND OLD.status <> 'validee' AND 'preventive' = ANY(NEW.types) THEN
    UPDATE maintenance_plans mp SET last_done_on = d, next_due_on = (d + make_interval(months => mp.periodicity_months))::date
     WHERE mp.tenant_id = NEW.tenant_id AND mp.active AND (mp.last_done_on IS NULL OR mp.last_done_on <= d)
       AND mp.equipment_id IN (SELECT equipment_id FROM intervention_equipment WHERE intervention_id = NEW.id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_intervention_plans AFTER UPDATE OF status ON interventions FOR EACH ROW EXECUTE FUNCTION app.intervention_plans();

-- Éléments d'une intervention : verrouillés après validation/annulation
CREATE OR REPLACE FUNCTION app.intervention_child_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE i uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN i := OLD.intervention_id; ELSE i := NEW.intervention_id; END IF;
  IF i IS NOT NULL AND app.intervention_status(i) IN ('validee','annulee') THEN
    RAISE EXCEPTION 'Intervention validée : non modifiable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['intervention_equipment','measurements','training_attendees','signatures','intervention_photos','stock_movements'] LOOP
    EXECUTE format('CREATE TRIGGER trg_child_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app.intervention_child_guard()', t);
  END LOOP;
END $$;

-- Équipement intervenu → rattaché au projet (sans doublon)
CREATE OR REPLACE FUNCTION app.intervention_equipment_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_equipment (tenant_id, project_id, equipment_id)
  VALUES (NEW.tenant_id, app.intervention_project(NEW.intervention_id), NEW.equipment_id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ie_link AFTER INSERT ON intervention_equipment FOR EACH ROW EXECUTE FUNCTION app.intervention_equipment_link();

-- Réserve liée à une intervention : même projet
CREATE OR REPLACE FUNCTION app.reservation_links() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.intervention_id IS NOT NULL AND app.intervention_project(NEW.intervention_id) IS DISTINCT FROM NEW.project_id THEN
    RAISE EXCEPTION 'Pièces incohérentes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_reservation_links BEFORE INSERT OR UPDATE ON reservations FOR EACH ROW EXECUTE FUNCTION app.reservation_links();

-- Signatures immuables
CREATE OR REPLACE FUNCTION app.signature_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Signature immuable' USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER trg_signature_immutable BEFORE UPDATE ON signatures FOR EACH ROW EXECUTE FUNCTION app.signature_immutable();

-- Stock : jamais négatif (verrou sur la pièce pour les sorties concurrentes)
CREATE OR REPLACE FUNCTION app.stock_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE lvl numeric;
BEGIN
  PERFORM 1 FROM parts WHERE id = NEW.part_id FOR UPDATE;
  SELECT coalesce(sum(quantity), 0) INTO lvl FROM stock_movements WHERE part_id = NEW.part_id;
  IF lvl + NEW.quantity < 0 THEN
    RAISE EXCEPTION 'Stock insuffisant' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.intervention_id IS NOT NULL THEN NEW.project_id := app.intervention_project(NEW.intervention_id); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_stock_guard BEFORE INSERT ON stock_movements FOR EACH ROW EXECUTE FUNCTION app.stock_guard();

-- ---------------------------------------------------------------------------
-- Triggers standards et RLS
-- ---------------------------------------------------------------------------
SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY[
  'equipment','equipment_documents','maintenance_plans','parts','interventions','intervention_equipment','measurements',
  'training_attendees','signatures','intervention_photos','intervention_reports','stock_movements'
]) AS t;
CREATE TRIGGER trg_audit AFTER INSERT OR DELETE ON project_equipment FOR EACH ROW EXECUTE FUNCTION app.audit_row();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('equipment',              'app.tenant_ok(tenant_id) AND app.bio_read()', 'app.tenant_ok(tenant_id) AND app.bio_write()', false),
    ('equipment_documents',    'app.tenant_ok(tenant_id) AND app.bio_read()', 'app.tenant_ok(tenant_id) AND app.bio_write()', true),
    ('maintenance_plans',      'app.tenant_ok(tenant_id) AND app.bio_read()', 'app.tenant_ok(tenant_id) AND app.has_role(''admin'',''direction'',''chef_projet'')', true),
    ('parts',                  'app.tenant_ok(tenant_id) AND app.bio_read()', 'app.tenant_ok(tenant_id) AND app.bio_write()', false),
    ('interventions',          'app.project_ok(tenant_id, project_id) AND app.bio_read()', 'app.project_write_ok(tenant_id, project_id)', false),
    ('intervention_equipment', 'app.project_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_read()', 'app.project_write_ok(tenant_id, app.intervention_project(intervention_id))', true),
    ('measurements',           'app.project_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_read()', 'app.project_write_ok(tenant_id, app.intervention_project(intervention_id))', true),
    ('training_attendees',     'app.project_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_read()', 'app.project_write_ok(tenant_id, app.intervention_project(intervention_id))', true),
    ('signatures',             'app.project_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_read()', 'app.project_write_ok(tenant_id, app.intervention_project(intervention_id))', true),
    ('intervention_photos',    'app.project_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_read()', 'app.project_write_ok(tenant_id, app.intervention_project(intervention_id))', true),
    ('intervention_reports',   'app.project_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_read()', 'app.project_write_ok(tenant_id, app.intervention_project(intervention_id))', false)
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

-- Mouvements de stock : insertion seule (correction par mouvement inverse)
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON stock_movements TO app_authenticated;
CREATE POLICY stock_movements_select ON stock_movements FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.bio_read());
CREATE POLICY stock_movements_insert ON stock_movements FOR INSERT TO app_authenticated WITH CHECK (
  app.tenant_ok(tenant_id) AND app.bio_write()
  AND (intervention_id IS NULL OR app.project_write_ok(tenant_id, app.intervention_project(intervention_id))));

ALTER TABLE project_equipment ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON project_equipment TO app_authenticated;
CREATE POLICY pe_select ON project_equipment FOR SELECT TO app_authenticated USING (app.project_ok(tenant_id, project_id));
CREATE POLICY pe_insert ON project_equipment FOR INSERT TO app_authenticated WITH CHECK (app.project_write_ok(tenant_id, project_id));
CREATE POLICY pe_delete ON project_equipment FOR DELETE TO app_authenticated USING (app.project_manage_ok(tenant_id, project_id));

-- Documents : PV, photos et pièces d'équipement lisibles dans le périmètre biomédical/projet
DROP POLICY documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    app.biz_read() OR created_by = app.current_user_id()
    OR EXISTS (SELECT 1 FROM intervention_reports r WHERE r.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_photos p WHERE p.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM equipment_documents d WHERE d.document_id = documents.id)
  )
);
