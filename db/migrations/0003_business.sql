-- K'BIO ONE — Migration 0003 : Business (opportunités, AO, consultations, devis, comparateur, offres), documents, taux de change

CREATE OR REPLACE FUNCTION app.biz_read() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app.has_role('admin', 'direction', 'chef_projet', 'lecture') $$;
CREATE OR REPLACE FUNCTION app.biz_write() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app.has_role('admin', 'direction', 'chef_projet') $$;

-- ---------------------------------------------------------------------------
-- Documents (originaux conservés, déduplication par empreinte)
-- ---------------------------------------------------------------------------
CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  filename    text NOT NULL CHECK (length(filename) BETWEEN 1 AND 300),
  mime_type   text NOT NULL,
  size_bytes  bigint NOT NULL CHECK (size_bytes >= 0),
  sha256      char(64) NOT NULL,
  storage_key text NOT NULL,
  category    text NOT NULL DEFAULT 'autre',
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, sha256),
  UNIQUE (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Taux de change datés (1 base = rate quote)
-- ---------------------------------------------------------------------------
CREATE TABLE fx_rates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  base_currency  char(3) NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
  quote_currency char(3) NOT NULL CHECK (quote_currency ~ '^[A-Z]{3}$'),
  rate        numeric(20,10) NOT NULL CHECK (rate > 0),
  rate_date   date NOT NULL,
  source      text NOT NULL CHECK (length(source) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  CHECK (base_currency <> quote_currency),
  UNIQUE (tenant_id, base_currency, quote_currency, rate_date)
);

-- ---------------------------------------------------------------------------
-- Opportunités
-- ---------------------------------------------------------------------------
CREATE TYPE app.opportunity_stage AS ENUM
  ('detecte','qualifie','go_nogo','consultation','chiffrage','offre_envoyee','negociation','gagne','perdu','abandonne');

CREATE TABLE opportunities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  legal_entity_id uuid NOT NULL,
  client_org_id uuid,
  country     char(2) CHECK (country ~ '^[A-Z]{2}$'),
  project_type text NOT NULL DEFAULT 'autre' CHECK (project_type IN ('ingenierie','installation','oxygene','maintenance','vente','audit','conseil','autre')),
  stage       app.opportunity_stage NOT NULL DEFAULT 'detecte',
  go_decision text CHECK (go_decision IN ('go','nogo')),
  go_rationale text,
  owner_id    uuid REFERENCES users(id),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  estimated_amount numeric(18,2) CHECK (estimated_amount >= 0),
  probability smallint CHECK (probability BETWEEN 0 AND 100),
  funding     text,
  source_url  text,
  deadline    date,
  next_action text,
  next_action_date date,
  description text,
  close_reason text,
  project_id  uuid,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(title) || ' ' || app.norm(funding) || ' ' || coalesce(country::text, ''))) STORED,
  UNIQUE (tenant_id, id),
  UNIQUE (project_id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)
);
CREATE INDEX opportunities_stage_idx ON opportunities(tenant_id, stage);
CREATE INDEX opportunities_search_idx ON opportunities USING gin(search);

CREATE TABLE opportunity_stage_history (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  from_stage  app.opportunity_stage,
  to_stage    app.opportunity_stage NOT NULL,
  reason      text,
  owner_id    uuid,
  next_action text,
  next_action_date date,
  changed_by  uuid,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX osh_opp_idx ON opportunity_stage_history(opportunity_id, id DESC);

ALTER TABLE projects ADD COLUMN source_opportunity_id uuid UNIQUE;
ALTER TABLE projects ADD COLUMN source_proposal_version_id uuid;

-- Appels d'offres (veille) — dédupliqués par URL source et par référence
CREATE TABLE tenders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid,
  reference   text,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  buyer_org_id uuid,
  country     char(2) CHECK (country ~ '^[A-Z]{2}$'),
  source_url  text,
  funding     text,
  deadline    timestamptz,
  criteria    text,
  eligibility text,
  status      text NOT NULL DEFAULT 'veille' CHECK (status IN ('veille','analyse','retenu','ecarte')),
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(title) || ' ' || app.norm(reference) || ' ' || app.norm(funding))) STORED,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE SET NULL (opportunity_id),
  FOREIGN KEY (tenant_id, buyer_org_id) REFERENCES organizations(tenant_id, id)
);
CREATE UNIQUE INDEX tenders_url_uq ON tenders(tenant_id, lower(source_url)) WHERE source_url IS NOT NULL;
CREATE UNIQUE INDEX tenders_ref_uq ON tenders(tenant_id, app.norm(reference)) WHERE reference IS NOT NULL;

-- Lignes de besoin (par lot)
CREATE TABLE requirements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  lot         text NOT NULL DEFAULT '1',
  line_no     integer NOT NULL CHECK (line_no > 0),
  reference   text,
  designation text NOT NULL CHECK (length(designation) BETWEEN 1 AND 1000),
  quantity    numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit        text NOT NULL DEFAULT 'u',
  specs       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (opportunity_id, lot, line_no),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE
);

-- Consultations fournisseurs
CREATE TABLE rfqs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  lot         text,
  due_date    date,
  conditions  text,
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','envoyee','cloturee')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE rfq_suppliers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rfq_id      uuid NOT NULL,
  supplier_org_id uuid NOT NULL,
  contact_id  uuid,
  status      text NOT NULL DEFAULT 'a_envoyer' CHECK (status IN ('a_envoyer','envoyee','relancee','repondu','decline')),
  sent_on     date,
  last_reminder_on date,
  reminder_count integer NOT NULL DEFAULT 0,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (rfq_id, supplier_org_id),
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES rfqs(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supplier_org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts(tenant_id, id)
);

-- Devis fournisseurs
CREATE TABLE supplier_quotes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  rfq_id      uuid,
  supplier_org_id uuid NOT NULL,
  quote_ref   text,
  quote_date  date,
  validity_date date,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  incoterm    text CHECK (incoterm IS NULL OR incoterm IN ('EXW','FCA','FAS','FOB','CFR','CIF','CPT','CIP','DAP','DPU','DDP')),
  payment_terms text,
  lead_time_days integer CHECK (lead_time_days >= 0),
  warranty_months integer CHECK (warranty_months >= 0),
  training_included boolean NOT NULL DEFAULT false,
  after_sales text,
  transport_included boolean NOT NULL DEFAULT false,
  conformity_notes text,
  document_id uuid,
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','valide')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES rfqs(tenant_id, id) ON DELETE SET NULL (rfq_id),
  FOREIGN KEY (tenant_id, supplier_org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
CREATE INDEX supplier_quotes_opp_idx ON supplier_quotes(tenant_id, opportunity_id);

CREATE TABLE quote_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  quote_id    uuid NOT NULL,
  line_no     integer NOT NULL CHECK (line_no > 0),
  reference   text,
  designation text NOT NULL CHECK (length(designation) BETWEEN 1 AND 1000),
  quantity    numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit        text,
  unit_price  numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  discount_pct numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  tax_pct     numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_pct BETWEEN 0 AND 100),
  is_option   boolean NOT NULL DEFAULT false,
  is_accessory boolean NOT NULL DEFAULT false,
  provenance  jsonb,
  confidence  numeric(4,3) CHECK (confidence BETWEEN 0 AND 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (quote_id, line_no),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES supplier_quotes(tenant_id, id) ON DELETE CASCADE
);

-- Rapprochements besoin ↔ ligne de devis (validés par un humain, sauf correspondance exacte de référence)
CREATE TABLE comparison_matches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  requirement_id uuid NOT NULL,
  quote_line_id uuid NOT NULL,
  method      text NOT NULL CHECK (method IN ('reference','manuel','suggestion')),
  score       numeric(4,3),
  validated   boolean NOT NULL DEFAULT false,
  validated_by uuid REFERENCES users(id),
  validated_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (quote_line_id),
  FOREIGN KEY (tenant_id, requirement_id) REFERENCES requirements(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, quote_line_id) REFERENCES quote_lines(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX comparison_matches_req_idx ON comparison_matches(requirement_id);

-- Offres et versions immuables une fois validées
CREATE TABLE proposals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL UNIQUE,
  title       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE proposal_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  proposal_id uuid NOT NULL,
  version_no  integer NOT NULL CHECK (version_no > 0),
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','validee')),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  mobilisation_cost numeric(18,2) NOT NULL DEFAULT 0 CHECK (mobilisation_cost >= 0),
  personnel_cost numeric(18,2) NOT NULL DEFAULT 0 CHECK (personnel_cost >= 0),
  other_cost  numeric(18,2) NOT NULL DEFAULT 0 CHECK (other_cost >= 0),
  risk_pct    numeric(7,4) NOT NULL DEFAULT 0 CHECK (risk_pct BETWEEN 0 AND 100),
  validity_days integer,
  notes       text,
  total_cost  numeric(18,2),
  total_price numeric(18,2),
  validated_by uuid REFERENCES users(id),
  validated_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (proposal_id, version_no),
  FOREIGN KEY (tenant_id, proposal_id) REFERENCES proposals(tenant_id, id) ON DELETE CASCADE,
  CHECK (status <> 'validee' OR (validated_by IS NOT NULL AND total_price IS NOT NULL))
);

CREATE TABLE proposal_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version_id  uuid NOT NULL,
  line_no     integer NOT NULL CHECK (line_no > 0),
  requirement_id uuid,
  source_quote_line_id uuid,
  designation text NOT NULL CHECK (length(designation) BETWEEN 1 AND 1000),
  quantity    numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit        text,
  unit_purchase numeric(18,4) NOT NULL DEFAULT 0 CHECK (unit_purchase >= 0),
  purchase_currency char(3) NOT NULL CHECK (purchase_currency ~ '^[A-Z]{3}$'),
  fx_rate     numeric(20,10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  freight_pct numeric(7,4) NOT NULL DEFAULT 0 CHECK (freight_pct BETWEEN 0 AND 1000),
  customs_pct numeric(7,4) NOT NULL DEFAULT 0 CHECK (customs_pct BETWEEN 0 AND 1000),
  margin_pct  numeric(7,4) NOT NULL DEFAULT 0 CHECK (margin_pct >= 0 AND margin_pct < 100),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (version_id, line_no),
  FOREIGN KEY (tenant_id, version_id) REFERENCES proposal_versions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, requirement_id) REFERENCES requirements(tenant_id, id) ON DELETE SET NULL (requirement_id),
  FOREIGN KEY (tenant_id, source_quote_line_id) REFERENCES quote_lines(tenant_id, id) ON DELETE SET NULL (source_quote_line_id)
);

-- Immutabilité des versions validées
CREATE OR REPLACE FUNCTION app.proposal_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'validee' THEN RAISE EXCEPTION 'Version d''offre validée immuable' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'validee' THEN RAISE EXCEPTION 'Version d''offre validée immuable' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_pv_guard BEFORE UPDATE OR DELETE ON proposal_versions FOR EACH ROW EXECUTE FUNCTION app.proposal_version_guard();

CREATE OR REPLACE FUNCTION app.proposal_line_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE v uuid := coalesce(NEW.version_id, OLD.version_id);
BEGIN
  IF EXISTS (SELECT 1 FROM proposal_versions WHERE id = v AND status = 'validee') THEN
    RAISE EXCEPTION 'Version d''offre validée immuable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER trg_pl_guard BEFORE INSERT OR UPDATE OR DELETE ON proposal_lines FOR EACH ROW EXECUTE FUNCTION app.proposal_line_guard();

-- ---------------------------------------------------------------------------
-- Workflow opportunité
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.opportunity_transition_ok(f app.opportunity_stage, t app.opportunity_stage) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT f = t OR (f, t) IN (
    ('detecte','qualifie'), ('detecte','perdu'), ('detecte','abandonne'),
    ('qualifie','go_nogo'), ('qualifie','detecte'), ('qualifie','perdu'), ('qualifie','abandonne'),
    ('go_nogo','consultation'), ('go_nogo','qualifie'), ('go_nogo','abandonne'),
    ('consultation','chiffrage'), ('consultation','go_nogo'), ('consultation','perdu'), ('consultation','abandonne'),
    ('chiffrage','offre_envoyee'), ('chiffrage','consultation'), ('chiffrage','perdu'), ('chiffrage','abandonne'),
    ('offre_envoyee','negociation'), ('offre_envoyee','gagne'), ('offre_envoyee','perdu'), ('offre_envoyee','abandonne'),
    ('negociation','gagne'), ('negociation','offre_envoyee'), ('negociation','perdu'), ('negociation','abandonne'),
    ('perdu','qualifie'), ('abandonne','qualifie')
  )
$$;

CREATE OR REPLACE FUNCTION app.opportunity_has_validated_offer(o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT EXISTS (SELECT 1 FROM proposals p JOIN proposal_versions v ON v.proposal_id = p.id WHERE p.opportunity_id = o AND v.status = 'validee')
$$;

CREATE OR REPLACE FUNCTION app.opportunity_stage_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE r text := NULLIF(current_setting('app.reason', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO opportunity_stage_history (tenant_id, opportunity_id, from_stage, to_stage, reason, owner_id, next_action, next_action_date, changed_by)
    VALUES (NEW.tenant_id, NEW.id, NULL, NEW.stage, 'création', NEW.owner_id, NEW.next_action, NEW.next_action_date, app.current_user_id());
    RETURN NEW;
  END IF;
  IF NEW.stage IS DISTINCT FROM OLD.stage THEN
    IF NOT app.opportunity_transition_ok(OLD.stage, NEW.stage) THEN
      RAISE EXCEPTION 'Transition interdite : % → %', OLD.stage, NEW.stage USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.stage = 'consultation' AND OLD.stage = 'go_nogo' AND NEW.go_decision IS DISTINCT FROM 'go' THEN
      RAISE EXCEPTION 'Décision Go requise' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.stage IN ('perdu','abandonne') AND coalesce(r, NEW.close_reason) IS NULL THEN
      RAISE EXCEPTION 'Motif requis' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.stage IN ('offre_envoyee','gagne') AND NOT app.opportunity_has_validated_offer(NEW.id) THEN
      RAISE EXCEPTION 'Offre validée requise' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.project_id IS NOT NULL THEN
      RAISE EXCEPTION 'Opportunité convertie : statut figé' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.stage IN ('perdu','abandonne') AND NEW.close_reason IS NULL THEN NEW.close_reason := r; END IF;
    INSERT INTO opportunity_stage_history (tenant_id, opportunity_id, from_stage, to_stage, reason, owner_id, next_action, next_action_date, changed_by)
    VALUES (NEW.tenant_id, NEW.id, OLD.stage, NEW.stage, r, NEW.owner_id, NEW.next_action, NEW.next_action_date, app.current_user_id());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_opp_stage_ins AFTER INSERT ON opportunities FOR EACH ROW EXECUTE FUNCTION app.opportunity_stage_guard();
CREATE TRIGGER trg_opp_stage_upd BEFORE UPDATE ON opportunities FOR EACH ROW EXECUTE FUNCTION app.opportunity_stage_guard();

-- Conversion idempotente opportunité gagnée → projet (exécutée sous les droits de l'appelant, RLS incluse)
CREATE OR REPLACE FUNCTION app.convert_opportunity(p_opp uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  o   opportunities%ROWTYPE;
  pv  uuid;
  pid uuid;
  ecode text;
  code text;
BEGIN
  SELECT * INTO o FROM opportunities WHERE id = p_opp FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Opportunité introuvable' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF o.project_id IS NOT NULL THEN RETURN o.project_id; END IF;
  IF o.stage <> 'gagne' THEN RAISE EXCEPTION 'Seule une opportunité gagnée est convertible' USING ERRCODE = 'check_violation'; END IF;
  SELECT v.id INTO pv FROM proposals p JOIN proposal_versions v ON v.proposal_id = p.id
    WHERE p.opportunity_id = o.id AND v.status = 'validee' ORDER BY v.version_no DESC LIMIT 1;
  SELECT le.code INTO ecode FROM legal_entities le WHERE le.id = o.legal_entity_id;
  code := app.next_project_code(ecode);
  pid := gen_random_uuid();
  INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, client_org_id, project_type, country, manager_id, currency,
                        description, source_opportunity_id, source_proposal_version_id)
  VALUES (pid, o.tenant_id, code, o.title, o.legal_entity_id, o.client_org_id, o.project_type, o.country, o.owner_id, o.currency,
          o.description, o.id, pv);
  INSERT INTO activities (tenant_id, project_id, kind, title, body)
  VALUES (o.tenant_id, pid, 'decision', 'Création depuis l''opportunité gagnée',
          'Projet créé depuis l''opportunité « ' || o.title || ' » (offre validée ' || coalesce(pv::text, '—') || ').');
  -- Lien inverse : la contrainte de statut figé ne s'applique pas ici (le stage ne change pas)
  UPDATE opportunities SET project_id = pid WHERE id = o.id;
  RETURN pid;
END $$;
GRANT EXECUTE ON FUNCTION app.convert_opportunity(uuid) TO app_authenticated;

-- ---------------------------------------------------------------------------
-- Triggers standards et RLS
-- ---------------------------------------------------------------------------
SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY[
  'documents','fx_rates','opportunities','tenders','requirements','rfqs','rfq_suppliers','supplier_quotes','quote_lines',
  'comparison_matches','proposals','proposal_versions','proposal_lines'
]) AS t;

CREATE OR REPLACE FUNCTION app.opp_ok(t uuid, o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.tenant_ok(t) AND app.biz_read() AND EXISTS (
    SELECT 1 FROM opportunities op WHERE op.id = o AND op.tenant_id = t AND app.entity_ok(t, op.legal_entity_id))
$$;

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON documents TO app_authenticated;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND (app.biz_read() OR created_by = app.current_user_id()));
CREATE POLICY documents_insert ON documents FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND NOT app.has_role('lecture'));
CREATE POLICY documents_update ON documents FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND (app.has_role('admin','direction') OR created_by = app.current_user_id()));

ALTER TABLE fx_rates ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON fx_rates TO app_authenticated;
CREATE POLICY fx_select ON fx_rates FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id));
CREATE POLICY fx_insert ON fx_rates FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.has_role('admin','direction','finance','chef_projet'));
CREATE POLICY fx_update ON fx_rates FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.has_role('admin','direction','finance'));

ALTER TABLE opportunities ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON opportunities TO app_authenticated;
CREATE POLICY opp_select ON opportunities FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.biz_read() AND app.entity_ok(tenant_id, legal_entity_id));
CREATE POLICY opp_insert ON opportunities FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.biz_write() AND app.entity_ok(tenant_id, legal_entity_id));
CREATE POLICY opp_update ON opportunities FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.biz_write() AND app.entity_ok(tenant_id, legal_entity_id))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.entity_ok(tenant_id, legal_entity_id));

ALTER TABLE opportunity_stage_history ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON opportunity_stage_history TO app_authenticated;
CREATE POLICY osh_select ON opportunity_stage_history FOR SELECT TO app_authenticated USING (app.opp_ok(tenant_id, opportunity_id));

ALTER TABLE tenders ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON tenders TO app_authenticated;
CREATE POLICY tenders_select ON tenders FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.biz_read());
CREATE POLICY tenders_insert ON tenders FOR INSERT TO app_authenticated WITH CHECK (app.tenant_ok(tenant_id) AND app.biz_write());
CREATE POLICY tenders_update ON tenders FOR UPDATE TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.biz_write());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['requirements','rfqs','supplier_quotes','proposals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_authenticated', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (app.opp_ok(tenant_id, opportunity_id))', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (app.opp_ok(tenant_id, opportunity_id) AND app.biz_write())', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (app.opp_ok(tenant_id, opportunity_id) AND app.biz_write()) WITH CHECK (app.opp_ok(tenant_id, opportunity_id))', t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_authenticated USING (app.opp_ok(tenant_id, opportunity_id) AND app.biz_write())', t || '_delete', t);
  END LOOP;
END $$;

-- Tables enfants de second niveau : accès via le parent
CREATE OR REPLACE FUNCTION app.rfq_ok(t uuid, r uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT EXISTS (SELECT 1 FROM rfqs x WHERE x.id = r AND x.tenant_id = t AND app.opp_ok(t, x.opportunity_id)) $$;
CREATE OR REPLACE FUNCTION app.quote_ok(t uuid, q uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT EXISTS (SELECT 1 FROM supplier_quotes x WHERE x.id = q AND x.tenant_id = t AND app.opp_ok(t, x.opportunity_id)) $$;
CREATE OR REPLACE FUNCTION app.req_ok(t uuid, r uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT EXISTS (SELECT 1 FROM requirements x WHERE x.id = r AND x.tenant_id = t AND app.opp_ok(t, x.opportunity_id)) $$;
CREATE OR REPLACE FUNCTION app.pv_ok(t uuid, v uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT EXISTS (SELECT 1 FROM proposal_versions x JOIN proposals p ON p.id = x.proposal_id WHERE x.id = v AND x.tenant_id = t AND app.opp_ok(t, p.opportunity_id)) $$;
CREATE OR REPLACE FUNCTION app.proposal_ok(t uuid, p uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT EXISTS (SELECT 1 FROM proposals x WHERE x.id = p AND x.tenant_id = t AND app.opp_ok(t, x.opportunity_id)) $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('rfq_suppliers', 'app.rfq_ok(tenant_id, rfq_id)'),
    ('quote_lines', 'app.quote_ok(tenant_id, quote_id)'),
    ('comparison_matches', 'app.req_ok(tenant_id, requirement_id)'),
    ('proposal_versions', 'app.proposal_ok(tenant_id, proposal_id)'),
    ('proposal_lines', 'app.pv_ok(tenant_id, version_id)')
  ) AS v(tbl, cond) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_authenticated', r.tbl);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (%s)', r.tbl || '_select', r.tbl, r.cond);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (%s AND app.biz_write())', r.tbl || '_insert', r.tbl, r.cond);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (%s AND app.biz_write())', r.tbl || '_update', r.tbl, r.cond);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_authenticated USING (%s AND app.biz_write())', r.tbl || '_delete', r.tbl, r.cond);
  END LOOP;
END $$;

GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_authenticated;

-- Un même document ne peut être importé deux fois comme devis d'une opportunité (idempotence)
CREATE UNIQUE INDEX supplier_quotes_doc_uq ON supplier_quotes(opportunity_id, document_id) WHERE document_id IS NOT NULL;
