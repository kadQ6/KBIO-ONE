-- K'BIO ONE — Migration 0002 : référentiels, projets, journal, actions, risques, réserves, jalons, recherche

CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- unaccent immuable pour colonnes générées / index
CREATE OR REPLACE FUNCTION app.norm(t text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(public.unaccent('public.unaccent'::regdictionary, coalesce(t, '')))
$$;

CREATE OR REPLACE FUNCTION app.arr_text(a text[]) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT coalesce(array_to_string(a, ' '), '') $$;

-- Rôles de lecture globale (tous les projets des entités autorisées)
CREATE OR REPLACE FUNCTION app.is_global_reader() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT app.has_role('admin', 'direction', 'finance', 'lecture') $$;

CREATE OR REPLACE FUNCTION app.can_write() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT app.has_role('admin', 'direction', 'chef_projet', 'technicien') $$;

-- ---------------------------------------------------------------------------
-- Référentiels
-- ---------------------------------------------------------------------------
CREATE TABLE organizations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  kinds       text[] NOT NULL DEFAULT '{}' CHECK (kinds <@ ARRAY['hopital','ministere','ong','bailleur','fournisseur','fabricant','partenaire','client','autre']),
  country     char(2) CHECK (country ~ '^[A-Z]{2}$'),
  city        text,
  address     text,
  website     text,
  email       text,
  phone       text,
  tax_id      text,
  notes       text,
  tags        text[] NOT NULL DEFAULT '{}',
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', app.norm(name) || ' ' || app.norm(city) || ' ' || coalesce(country::text, '') || ' ' || app.norm(app.arr_text(tags)))
  ) STORED,
  UNIQUE (tenant_id, id)
);
CREATE INDEX organizations_tenant_idx ON organizations(tenant_id, name);
CREATE INDEX organizations_search_idx ON organizations USING gin(search);

CREATE TABLE contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  organization_id uuid,
  first_name  text,
  last_name   text NOT NULL CHECK (length(last_name) BETWEEN 1 AND 200),
  job_title   text,
  email       text,
  phone       text,
  roles       text[] NOT NULL DEFAULT '{}',
  notes       text,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', app.norm(first_name) || ' ' || app.norm(last_name) || ' ' || app.norm(job_title) || ' ' || app.norm(email))
  ) STORED,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES organizations(tenant_id, id)
);
CREATE INDEX contacts_org_idx ON contacts(tenant_id, organization_id);
CREATE INDEX contacts_search_idx ON contacts USING gin(search);

CREATE TABLE sites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  organization_id uuid,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  country     char(2) CHECK (country ~ '^[A-Z]{2}$'),
  city        text,
  address     text,
  latitude    numeric(9,6),
  longitude   numeric(9,6),
  notes       text,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(name) || ' ' || app.norm(city))) STORED,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES organizations(tenant_id, id)
);
CREATE INDEX sites_org_idx ON sites(tenant_id, organization_id);

-- Hiérarchie site → bâtiment/service → salle (auto-référente)
CREATE TABLE locations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id     uuid NOT NULL,
  parent_id   uuid,
  kind        text NOT NULL CHECK (kind IN ('batiment','service','etage','salle','autre')),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  code        text,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, parent_id) REFERENCES locations(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX locations_site_idx ON locations(tenant_id, site_id);

-- ---------------------------------------------------------------------------
-- Projets
-- ---------------------------------------------------------------------------
CREATE TYPE app.project_status AS ENUM ('preparation', 'actif', 'suspendu', 'cloture', 'cloture_final', 'annule');

CREATE TABLE projects (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{1,39}$'),
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  legal_entity_id uuid NOT NULL,
  client_org_id uuid,
  project_type text NOT NULL CHECK (project_type IN ('ingenierie','installation','oxygene','maintenance','vente','audit','conseil','autre')),
  country     char(2) CHECK (country ~ '^[A-Z]{2}$'),
  status      app.project_status NOT NULL DEFAULT 'preparation',
  manager_id  uuid REFERENCES users(id),
  start_date  date,
  end_date    date,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  contract_ref text,
  description text,
  hidden_tabs text[] NOT NULL DEFAULT '{}',
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', app.norm(code) || ' ' || app.norm(title) || ' ' || app.norm(contract_ref) || ' ' || coalesce(country::text, ''))
  ) STORED,
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES organizations(tenant_id, id)
);
CREATE INDEX projects_tenant_status_idx ON projects(tenant_id, status);
CREATE INDEX projects_search_idx ON projects USING gin(search);

CREATE TABLE project_members (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_role text NOT NULL DEFAULT 'membre' CHECK (project_role IN ('responsable','membre','technicien','observateur')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_members_user_idx ON project_members(user_id);

CREATE TABLE project_sites (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  site_id     uuid NOT NULL,
  PRIMARY KEY (project_id, site_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id)
);

CREATE TABLE project_status_history (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  project_id  uuid NOT NULL,
  from_status app.project_status,
  to_status   app.project_status NOT NULL,
  reason      text,
  changed_by  uuid,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX psh_project_idx ON project_status_history(project_id, changed_at DESC);

-- Transitions autorisées (doublées côté TS : src/lib/projects/status.ts)
CREATE OR REPLACE FUNCTION app.project_transition_ok(f app.project_status, t app.project_status) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT f = t OR (f, t) IN (
    ('preparation','actif'), ('preparation','annule'),
    ('actif','suspendu'), ('actif','cloture'), ('actif','annule'),
    ('suspendu','actif'), ('suspendu','cloture'), ('suspendu','annule'),
    ('cloture','cloture_final'), ('cloture','actif')
  )
$$;

CREATE OR REPLACE FUNCTION app.project_status_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO project_status_history (tenant_id, project_id, from_status, to_status, reason, changed_by)
    VALUES (NEW.tenant_id, NEW.id, NULL, NEW.status, 'création', app.current_user_id());
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT app.project_transition_ok(OLD.status, NEW.status) THEN
      RAISE EXCEPTION 'Transition de statut interdite : % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO project_status_history (tenant_id, project_id, from_status, to_status, reason, changed_by)
    VALUES (NEW.tenant_id, NEW.id, OLD.status, NEW.status, NULLIF(current_setting('app.reason', true), ''), app.current_user_id());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_project_status AFTER INSERT OR UPDATE OF status ON projects
  FOR EACH ROW EXECUTE FUNCTION app.project_status_guard();

-- Numérotation des projets : PREFIX-AAAA-NNN
CREATE TABLE project_code_counters (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  prefix    text NOT NULL,
  year      integer NOT NULL,
  last_value integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, prefix, year)
);
CREATE OR REPLACE FUNCTION app.next_project_code(p_prefix text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE
  t uuid := app.current_tenant_id();
  y integer := extract(year FROM now())::int;
  v integer;
BEGIN
  IF NOT app.is_member() THEN RAISE EXCEPTION 'non autorisé' USING ERRCODE = 'insufficient_privilege'; END IF;
  INSERT INTO project_code_counters (tenant_id, prefix, year, last_value) VALUES (t, p_prefix, y, 1)
  ON CONFLICT (tenant_id, prefix, year) DO UPDATE SET last_value = project_code_counters.last_value + 1
  RETURNING last_value INTO v;
  RETURN p_prefix || '-' || y || '-' || lpad(v::text, 3, '0');
END $$;
GRANT EXECUTE ON FUNCTION app.next_project_code(text) TO app_authenticated;

-- Périmètre projet : lecteurs globaux (dans leurs entités) ou responsable/membre.
CREATE OR REPLACE FUNCTION app.project_ok(t uuid, p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.tenant_ok(t) AND EXISTS (
    SELECT 1 FROM projects pr
    WHERE pr.id = p AND pr.tenant_id = t
      AND (
        (app.is_global_reader() AND app.entity_ok(t, pr.legal_entity_id))
        OR pr.manager_id = app.current_user_id()
        OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = pr.id AND pm.user_id = app.current_user_id())
      )
  )
$$;

-- Écriture projet : admin/direction (entité autorisée) ou responsable/membre non observateur.
CREATE OR REPLACE FUNCTION app.project_write_ok(t uuid, p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.project_ok(t, p) AND app.can_write() AND (
    app.has_role('admin', 'direction')
    OR EXISTS (SELECT 1 FROM projects pr WHERE pr.id = p AND pr.manager_id = app.current_user_id())
    OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p AND pm.user_id = app.current_user_id() AND pm.project_role <> 'observateur')
  )
$$;

-- Gestion du projet (fiche, équipe, statut) : admin/direction ou responsable chef de projet.
CREATE OR REPLACE FUNCTION app.project_manage_ok(t uuid, p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.project_ok(t, p) AND (
    app.has_role('admin', 'direction')
    OR (app.has_role('chef_projet') AND (
      EXISTS (SELECT 1 FROM projects pr WHERE pr.id = p AND pr.manager_id = app.current_user_id())
      OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p AND pm.user_id = app.current_user_id() AND pm.project_role = 'responsable')
    ))
  )
$$;

-- ---------------------------------------------------------------------------
-- Journal, jalons, actions, risques, réserves
-- ---------------------------------------------------------------------------
CREATE TABLE activities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('note','evenement','decision','reunion','visite','incident','livraison')),
  occurred_on date NOT NULL DEFAULT current_date,
  title       text,
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  site_id     uuid,
  decided_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(title) || ' ' || app.norm(body))) STORED,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id)
);
CREATE INDEX activities_project_idx ON activities(tenant_id, project_id, occurred_on DESC);
CREATE INDEX activities_search_idx ON activities USING gin(search);

CREATE TABLE milestones (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  due_date    date NOT NULL,
  status      text NOT NULL DEFAULT 'prevu' CHECK (status IN ('prevu','en_cours','atteint','en_retard','annule')),
  owner_id    uuid REFERENCES users(id),
  depends_on  uuid,
  achieved_on date,
  external_url text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, depends_on) REFERENCES milestones(tenant_id, id) ON DELETE SET NULL (depends_on)
);
CREATE INDEX milestones_due_idx ON milestones(tenant_id, due_date) WHERE status NOT IN ('atteint','annule');

CREATE TABLE actions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description text,
  owner_id    uuid REFERENCES users(id),
  due_date    date,
  priority    smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
  status      text NOT NULL DEFAULT 'a_faire' CHECK (status IN ('a_faire','en_cours','bloquee','faite','annulee')),
  blocked_reason text,
  source_activity_id uuid,
  completed_at timestamptz,
  external_url text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(title) || ' ' || app.norm(description))) STORED,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, source_activity_id) REFERENCES activities(tenant_id, id) ON DELETE SET NULL (source_activity_id)
);
CREATE INDEX actions_open_idx ON actions(tenant_id, owner_id, due_date) WHERE status IN ('a_faire','en_cours','bloquee');
CREATE INDEX actions_project_idx ON actions(tenant_id, project_id);

CREATE TABLE risks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description text,
  probability smallint NOT NULL CHECK (probability BETWEEN 1 AND 5),
  impact      smallint NOT NULL CHECK (impact BETWEEN 1 AND 5),
  criticity   smallint GENERATED ALWAYS AS (probability * impact) STORED,
  owner_id    uuid REFERENCES users(id),
  mitigation  text,
  due_date    date,
  status      text NOT NULL DEFAULT 'ouvert' CHECK (status IN ('ouvert','surveille','clos')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX risks_open_idx ON risks(tenant_id, criticity DESC) WHERE status <> 'clos';

CREATE TABLE reservations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  location_text text,
  site_id     uuid,
  is_blocking boolean NOT NULL DEFAULT false,
  action_required text,
  evidence    text,
  status      text NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','levee_proposee','levee')),
  lifted_by   uuid REFERENCES users(id),
  lifted_at   timestamptz,
  lift_evidence text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id),
  CHECK (status <> 'levee' OR (lifted_by IS NOT NULL AND lifted_at IS NOT NULL AND lift_evidence IS NOT NULL))
);
CREATE INDEX reservations_open_idx ON reservations(tenant_id, project_id) WHERE status <> 'levee';

-- Levée validée : seules les personnes habilitées (gestion projet) avec preuve.
CREATE OR REPLACE FUNCTION app.reservation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'levee' AND OLD.status IS DISTINCT FROM 'levee' THEN
    IF NOT app.project_manage_ok(NEW.tenant_id, NEW.project_id) THEN
      RAISE EXCEPTION 'Levée de réserve réservée aux personnes habilitées' USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.lifted_by := app.current_user_id();
    NEW.lifted_at := now();
  END IF;
  IF OLD.status = 'levee' AND NEW.status <> 'levee' AND NOT app.project_manage_ok(NEW.tenant_id, NEW.project_id) THEN
    RAISE EXCEPTION 'Réouverture réservée aux personnes habilitées' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_reservation_guard BEFORE UPDATE ON reservations FOR EACH ROW EXECUTE FUNCTION app.reservation_guard();

CREATE OR REPLACE FUNCTION app.action_completed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'faite' AND OLD.status IS DISTINCT FROM 'faite' THEN NEW.completed_at := now();
  ELSIF NEW.status <> 'faite' THEN NEW.completed_at := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_action_completed BEFORE UPDATE OF status ON actions FOR EACH ROW EXECUTE FUNCTION app.action_completed();

-- Triggers standards
SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY[
  'organizations','contacts','sites','locations','projects','activities','milestones','actions','risks','reservations'
]) AS t;

-- Audit des tables de liaison (pas de colonne version)
CREATE TRIGGER trg_audit AFTER INSERT OR DELETE ON project_members FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER trg_audit AFTER INSERT OR DELETE ON project_sites FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organizations','contacts','sites','locations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_authenticated', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id))', t || '_select', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (app.tenant_ok(tenant_id) AND app.has_role('admin','direction','chef_projet'))$p$, t || '_insert', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.has_role('admin','direction','chef_projet')) WITH CHECK (app.tenant_ok(tenant_id))$p$, t || '_update', t);
  END LOOP;
END $$;

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON projects TO app_authenticated;
CREATE POLICY projects_select ON projects FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    (app.is_global_reader() AND app.entity_ok(tenant_id, legal_entity_id))
    OR manager_id = app.current_user_id()
    OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = projects.id AND pm.user_id = app.current_user_id())
  )
);
CREATE POLICY projects_insert ON projects FOR INSERT TO app_authenticated WITH CHECK (
  app.tenant_ok(tenant_id) AND app.has_role('admin','direction','chef_projet') AND app.entity_ok(tenant_id, legal_entity_id)
);
CREATE POLICY projects_update ON projects FOR UPDATE TO app_authenticated
  USING (app.project_manage_ok(tenant_id, id))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.entity_ok(tenant_id, legal_entity_id));

ALTER TABLE project_members ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON project_members TO app_authenticated;
CREATE POLICY pm_select ON project_members FOR SELECT TO app_authenticated USING (app.project_ok(tenant_id, project_id));
CREATE POLICY pm_insert ON project_members FOR INSERT TO app_authenticated WITH CHECK (app.project_manage_ok(tenant_id, project_id));
CREATE POLICY pm_update ON project_members FOR UPDATE TO app_authenticated USING (app.project_manage_ok(tenant_id, project_id));
CREATE POLICY pm_delete ON project_members FOR DELETE TO app_authenticated USING (app.project_manage_ok(tenant_id, project_id));

ALTER TABLE project_sites ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON project_sites TO app_authenticated;
CREATE POLICY ps_select ON project_sites FOR SELECT TO app_authenticated USING (app.project_ok(tenant_id, project_id));
CREATE POLICY ps_insert ON project_sites FOR INSERT TO app_authenticated WITH CHECK (app.project_manage_ok(tenant_id, project_id));
CREATE POLICY ps_delete ON project_sites FOR DELETE TO app_authenticated USING (app.project_manage_ok(tenant_id, project_id));

ALTER TABLE project_status_history ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON project_status_history TO app_authenticated;
CREATE POLICY psh_select ON project_status_history FOR SELECT TO app_authenticated USING (app.project_ok(tenant_id, project_id));

ALTER TABLE project_code_counters ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['activities','milestones','risks','reservations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_authenticated', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (app.project_ok(tenant_id, project_id))', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (app.project_write_ok(tenant_id, project_id))', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (app.project_write_ok(tenant_id, project_id)) WITH CHECK (app.project_write_ok(tenant_id, project_id))', t || '_update', t);
  END LOOP;
END $$;

-- Actions : rattachées à un projet (périmètre projet) ou personnelles (propriétaire/créateur, direction).
ALTER TABLE actions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON actions TO app_authenticated;
CREATE POLICY actions_select ON actions FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    (project_id IS NOT NULL AND app.project_ok(tenant_id, project_id))
    OR owner_id = app.current_user_id() OR created_by = app.current_user_id()
    OR (project_id IS NULL AND app.has_role('admin','direction'))
  )
);
CREATE POLICY actions_insert ON actions FOR INSERT TO app_authenticated WITH CHECK (
  app.tenant_ok(tenant_id) AND app.has_role('admin','direction','chef_projet','technicien','finance')
  AND (project_id IS NULL OR app.project_write_ok(tenant_id, project_id))
);
CREATE POLICY actions_update ON actions FOR UPDATE TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    owner_id = app.current_user_id() OR created_by = app.current_user_id()
    OR (project_id IS NOT NULL AND app.project_write_ok(tenant_id, project_id))
    OR app.has_role('admin','direction')
  )
) WITH CHECK (app.tenant_ok(tenant_id) AND (project_id IS NULL OR app.project_ok(tenant_id, project_id)));

GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_authenticated;

-- Le créateur d'un projet en devient automatiquement responsable (accès garanti sans élévation).
CREATE OR REPLACE FUNCTION app.project_add_creator() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NEW.created_by IS NOT NULL THEN
    INSERT INTO project_members (tenant_id, project_id, user_id, project_role, created_by)
    VALUES (NEW.tenant_id, NEW.id, NEW.created_by, 'responsable', NEW.created_by) ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.manager_id IS NOT NULL AND NEW.manager_id IS DISTINCT FROM NEW.created_by THEN
    INSERT INTO project_members (tenant_id, project_id, user_id, project_role, created_by)
    VALUES (NEW.tenant_id, NEW.id, NEW.manager_id, 'responsable', NEW.created_by) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_project_add_creator AFTER INSERT ON projects FOR EACH ROW EXECUTE FUNCTION app.project_add_creator();
