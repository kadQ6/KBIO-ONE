-- GMAO par projet : chaque équipement appartient à une base (un projet) ; demandes d'intervention / OT ;
-- paramètres, budget annuel et coûts de maintenance par projet. Lecture/écriture dans le périmètre du projet.

-- ---------------------------------------------------------------------------
-- Équipement → base GMAO unique (projet). Reprise : premier rattachement existant.
-- ---------------------------------------------------------------------------
ALTER TABLE equipment ADD COLUMN project_id uuid,
  ADD FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id);
UPDATE equipment e SET project_id = pe.project_id
  FROM (SELECT DISTINCT ON (equipment_id) equipment_id, project_id FROM project_equipment ORDER BY equipment_id, created_at) pe
  WHERE pe.equipment_id = e.id;
CREATE INDEX equipment_project_idx ON equipment(tenant_id, project_id) WHERE archived_at IS NULL;

DROP TRIGGER trg_ie_link ON intervention_equipment;
DROP FUNCTION app.intervention_equipment_link();
DROP TABLE project_equipment;

-- Transferts de base tracés
CREATE TABLE equipment_transfers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL,
  from_project_id uuid,
  to_project_id uuid,
  transferred_at timestamptz NOT NULL DEFAULT now(),
  transferred_by uuid REFERENCES users(id),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, from_project_id) REFERENCES projects(tenant_id, id),
  FOREIGN KEY (tenant_id, to_project_id) REFERENCES projects(tenant_id, id)
);
CREATE INDEX equipment_transfers_eq_idx ON equipment_transfers(tenant_id, equipment_id);

-- ---------------------------------------------------------------------------
-- Demandes d'intervention / ordres de travail (correctif)
-- ---------------------------------------------------------------------------
CREATE SEQUENCE app.work_order_code_seq;
GRANT USAGE ON SEQUENCE app.work_order_code_seq TO app_authenticated;

CREATE TABLE work_orders (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code         text NOT NULL DEFAULT '',
  project_id   uuid NOT NULL,
  equipment_id uuid,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description  text CHECK (length(description) <= 5000),
  requested_by text CHECK (length(requested_by) <= 200),
  reported_at  timestamptz NOT NULL DEFAULT now(),
  priority     text NOT NULL DEFAULT 'normale' CHECK (priority IN ('urgente','haute','normale','basse')),
  equipment_down boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'demande' CHECK (status IN ('demande','planifie','en_cours','resolu','cloture','rejete')),
  assignee_id  uuid REFERENCES users(id),
  planned_on   date,
  acknowledged_at timestamptz,
  started_at   timestamptz,
  resolved_at  timestamptz,
  closed_at    timestamptz,
  intervention_id uuid,
  resolution   text CHECK (length(resolution) <= 5000),
  reject_reason text CHECK (length(reject_reason) <= 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  search       tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(code) || ' ' || app.norm(title) || ' ' || app.norm(description))) STORED,
  UNIQUE (tenant_id, id),
  CHECK (status <> 'rejete' OR reject_reason IS NOT NULL),
  CHECK (status NOT IN ('resolu','cloture') OR resolution IS NOT NULL),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE SET NULL (intervention_id)
);
CREATE INDEX work_orders_project_idx ON work_orders(tenant_id, project_id, status);
CREATE INDEX work_orders_equipment_idx ON work_orders(tenant_id, equipment_id);
CREATE INDEX work_orders_search_idx ON work_orders USING gin(search);

-- Transitions, horodatages, cohérence équipement/projet, état de l'équipement (panne → en service à la résolution)
CREATE OR REPLACE FUNCTION app.work_order_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.code IS NULL OR NEW.code = '' THEN
      NEW.code := 'DI-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('app.work_order_code_seq')::text, 5, '0');
    END IF;
    IF NEW.status <> 'demande' THEN RAISE EXCEPTION 'Une demande commence au statut « demande »' USING ERRCODE = 'check_violation'; END IF;
  ELSE
    IF NEW.project_id <> OLD.project_id OR NEW.code <> OLD.code THEN RAISE EXCEPTION 'Projet et code non modifiables' USING ERRCODE = 'check_violation'; END IF;
    IF OLD.status IN ('cloture','rejete') THEN RAISE EXCEPTION 'Demande close : non modifiable' USING ERRCODE = 'check_violation'; END IF;
    IF NEW.status <> OLD.status THEN
      ok := CASE OLD.status
        WHEN 'demande'  THEN NEW.status IN ('planifie','en_cours','rejete')
        WHEN 'planifie' THEN NEW.status IN ('en_cours','rejete')
        WHEN 'en_cours' THEN NEW.status IN ('resolu')
        WHEN 'resolu'   THEN NEW.status IN ('cloture','en_cours')
        ELSE false END;
      IF NOT ok THEN RAISE EXCEPTION 'Transition non autorisée : % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation'; END IF;
      IF OLD.status = 'demande' THEN NEW.acknowledged_at := coalesce(NEW.acknowledged_at, now()); END IF;
      IF NEW.status = 'en_cours' THEN NEW.started_at := coalesce(NEW.started_at, now()); NEW.resolved_at := NULL; END IF;
      IF NEW.status = 'resolu' THEN NEW.resolved_at := coalesce(NEW.resolved_at, now()); END IF;
      IF NEW.status = 'cloture' THEN NEW.closed_at := now(); END IF;
    END IF;
  END IF;
  IF NEW.equipment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM equipment WHERE id = NEW.equipment_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'Équipement hors de la base GMAO du projet' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.intervention_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM interventions WHERE id = NEW.intervention_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'Intervention d''un autre projet' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.resolved_at IS NOT NULL AND NEW.resolved_at < NEW.reported_at THEN
    RAISE EXCEPTION 'Résolution antérieure au signalement' USING ERRCODE = 'check_violation';
  END IF;
  -- État de l'équipement
  IF NEW.equipment_id IS NOT NULL AND NEW.equipment_down THEN
    IF TG_OP = 'INSERT' OR NEW.status IN ('demande','planifie','en_cours') AND OLD.status NOT IN ('demande','planifie','en_cours') THEN
      UPDATE equipment SET status = 'en_panne' WHERE id = NEW.equipment_id AND status IN ('en_service','en_maintenance');
    ELSIF NEW.status IN ('resolu','rejete') AND OLD.status NOT IN ('resolu','rejete') THEN
      UPDATE equipment SET status = 'en_service' WHERE id = NEW.equipment_id AND status = 'en_panne'
        AND NOT EXISTS (SELECT 1 FROM work_orders w WHERE w.equipment_id = NEW.equipment_id AND w.id <> NEW.id AND w.equipment_down
                        AND w.status IN ('demande','planifie','en_cours'));
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_work_order_guard BEFORE INSERT OR UPDATE ON work_orders FOR EACH ROW EXECUTE FUNCTION app.work_order_guard();

-- ---------------------------------------------------------------------------
-- Paramètres, budget annuel et coûts de maintenance (devise du projet)
-- ---------------------------------------------------------------------------
CREATE TABLE gmao_settings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL UNIQUE,
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  hourly_rate  numeric(12,2) CHECK (hourly_rate >= 0),
  target_urgente_h integer NOT NULL DEFAULT 4 CHECK (target_urgente_h > 0),
  target_haute_h   integer NOT NULL DEFAULT 24 CHECK (target_haute_h > 0),
  target_normale_h integer NOT NULL DEFAULT 72 CHECK (target_normale_h > 0),
  target_basse_h   integer NOT NULL DEFAULT 168 CHECK (target_basse_h > 0),
  availability_target numeric(5,2) NOT NULL DEFAULT 95 CHECK (availability_target BETWEEN 0 AND 100),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE gmao_budget_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL,
  year         integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  category     text NOT NULL CHECK (category IN ('main_oeuvre','pieces','sous_traitance','contrats','autre')),
  amount       numeric(18,2) NOT NULL CHECK (amount >= 0),
  notes        text CHECK (length(notes) <= 2000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (project_id, year, category),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE maintenance_costs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL,
  incurred_on  date NOT NULL,
  category     text NOT NULL CHECK (category IN ('main_oeuvre','pieces','sous_traitance','contrats','autre')),
  nature       text NOT NULL DEFAULT 'correctif' CHECK (nature IN ('preventif','correctif','autre')),
  label        text NOT NULL CHECK (length(label) BETWEEN 1 AND 300),
  amount       numeric(18,2) NOT NULL CHECK (amount > 0),
  equipment_id uuid,
  work_order_id uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES work_orders(tenant_id, id) ON DELETE SET NULL (work_order_id)
);
CREATE INDEX maintenance_costs_project_idx ON maintenance_costs(tenant_id, project_id, incurred_on);

-- ---------------------------------------------------------------------------
-- Cohérences : intervention ↔ base de l'équipement ; transfert tracé, refusé si demande ouverte
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.equipment_base_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    IF EXISTS (SELECT 1 FROM work_orders WHERE equipment_id = NEW.id AND status NOT IN ('cloture','rejete')) THEN
      RAISE EXCEPTION 'Transfert impossible : demande d''intervention ouverte sur l''équipement' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO equipment_transfers (tenant_id, equipment_id, from_project_id, to_project_id, transferred_by)
    VALUES (NEW.tenant_id, NEW.id, OLD.project_id, NEW.project_id, app.current_user_id());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_equipment_base AFTER UPDATE OF project_id ON equipment FOR EACH ROW EXECUTE FUNCTION app.equipment_base_guard();

-- Équipement intervenu : doit appartenir à la base du projet de l'intervention (sans base → rattaché à ce projet)
CREATE OR REPLACE FUNCTION app.intervention_equipment_base() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE p uuid := app.intervention_project(NEW.intervention_id); e uuid;
BEGIN
  SELECT project_id INTO e FROM equipment WHERE id = NEW.equipment_id;
  IF e IS NULL THEN UPDATE equipment SET project_id = p WHERE id = NEW.equipment_id;
  ELSIF e <> p THEN RAISE EXCEPTION 'Équipement d''une autre base GMAO (transférez-le d''abord)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ie_base BEFORE INSERT ON intervention_equipment FOR EACH ROW EXECUTE FUNCTION app.intervention_equipment_base();

-- ---------------------------------------------------------------------------
-- Triggers standards et RLS
-- ---------------------------------------------------------------------------
SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY['work_orders','gmao_settings','gmao_budget_lines','maintenance_costs']) AS t;

-- Équipement : visible dans le périmètre de sa base (sans base : périmètre biomédical)
DROP POLICY equipment_select ON equipment;
DROP POLICY equipment_insert ON equipment;
DROP POLICY equipment_update ON equipment;
CREATE POLICY equipment_select ON equipment FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.bio_read() AND (project_id IS NULL OR app.project_ok(tenant_id, project_id)));
CREATE POLICY equipment_insert ON equipment FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write() AND (project_id IS NULL OR app.project_write_ok(tenant_id, project_id)));
CREATE POLICY equipment_update ON equipment FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.bio_write() AND (project_id IS NULL OR app.project_write_ok(tenant_id, project_id)))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write() AND (project_id IS NULL OR app.project_write_ok(tenant_id, project_id)));

ALTER TABLE equipment_transfers ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON equipment_transfers TO app_authenticated;
CREATE POLICY equipment_transfers_select ON equipment_transfers FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.bio_read());

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('work_orders',       'app.project_write_ok(tenant_id, project_id) AND app.bio_write()', false),
    ('gmao_settings',     'app.project_manage_ok(tenant_id, project_id)', false),
    ('gmao_budget_lines', 'app.project_manage_ok(tenant_id, project_id)', true),
    ('maintenance_costs', 'app.project_write_ok(tenant_id, project_id) AND app.bio_write()', true)
  ) AS v(tbl, wr, del) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE%s ON %I TO app_authenticated', CASE WHEN r.del THEN ', DELETE' ELSE '' END, r.tbl);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (app.project_ok(tenant_id, project_id) AND app.bio_read())', r.tbl || '_select', r.tbl);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (%s)', r.tbl || '_insert', r.tbl, r.wr);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (%s) WITH CHECK (%s)', r.tbl || '_update', r.tbl, r.wr, r.wr);
    IF r.del THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_authenticated USING (%s)', r.tbl || '_delete', r.tbl, r.wr);
    END IF;
  END LOOP;
END $$;
