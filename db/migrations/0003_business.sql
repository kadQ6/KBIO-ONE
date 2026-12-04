-- K'BIO ONE — Migration 0003 : Business (opportunités, appels d'offres, consultations, devis, comparateur, offres)
-- Confidentialité par entité juridique : toute donnée Business est rattachée à une opportunité, elle-même
-- rattachée à une entité. Les tables filles portent opportunity_id (clés composites) pour une RLS simple
-- et l'impossibilité de mélanger deux opportunités ou deux tenants.

-- ---------------------------------------------------------------------------
-- Numérotation générique (réutilise le compteur des projets avec un préfixe dédié)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.next_code(p_prefix text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = public, app AS $$ SELECT app.next_project_code(p_prefix) $$;
GRANT EXECUTE ON FUNCTION app.next_code(text) TO app_authenticated;

-- Accès Business : rôles commerciaux dans les entités autorisées
CREATE OR REPLACE FUNCTION app.business_ok(t uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.tenant_ok(t) AND app.entity_ok(t, e) AND app.has_role('admin', 'direction', 'chef_projet', 'lecture')
$$;
CREATE OR REPLACE FUNCTION app.business_write_ok(t uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT app.tenant_ok(t) AND app.entity_ok(t, e) AND app.has_role('admin', 'direction', 'chef_projet')
$$;

-- ---------------------------------------------------------------------------
-- Opportunités
-- ---------------------------------------------------------------------------
CREATE TYPE app.opp_stage AS ENUM (
  'detecte', 'qualifie', 'go_nogo', 'consultation', 'chiffrage', 'offre_envoyee', 'negociation', 'gagne', 'perdu', 'abandonne'
);

CREATE TABLE opportunities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{1,39}$'),
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  legal_entity_id uuid NOT NULL,
  client_org_id uuid,
  country     char(2) CHECK (country ~ '^[A-Z]{2}$'),
  stage       app.opp_stage NOT NULL DEFAULT 'detecte',
  source      text NOT NULL DEFAULT 'direct' CHECK (source IN ('appel_offres','direct','partenaire','reseau','veille','autre')),
  project_type text NOT NULL DEFAULT 'autre' CHECK (project_type IN ('ingenierie','installation','oxygene','maintenance','vente','audit','conseil','autre')),
  owner_id    uuid REFERENCES users(id),
  estimated_amount numeric(18,2) CHECK (estimated_amount IS NULL OR estimated_amount >= 0),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  probability smallint CHECK (probability IS NULL OR probability BETWEEN 0 AND 100),
  expected_decision_date date,
  next_action text,
  next_action_date date,
  go_decision text CHECK (go_decision IN ('go','no_go')),
  outcome_reason text,
  description text,
  converted_project_id uuid UNIQUE,
  converted_at timestamptz,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', app.norm(code) || ' ' || app.norm(title) || ' ' || coalesce(country::text, '') || ' ' || app.norm(description))
  ) STORED,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, converted_project_id) REFERENCES projects(tenant_id, id),
  CHECK ((converted_project_id IS NULL) = (converted_at IS NULL))
);
CREATE INDEX opportunities_stage_idx ON opportunities(tenant_id, stage);
CREATE INDEX opportunities_next_idx ON opportunities(tenant_id, owner_id, next_action_date) WHERE stage NOT IN ('gagne','perdu','abandonne');
CREATE INDEX opportunities_search_idx ON opportunities USING gin(search);

CREATE TABLE opportunity_stage_history (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  from_stage  app.opp_stage,
  to_stage    app.opp_stage NOT NULL,
  reason      text,
  owner_id    uuid,
  next_action text,
  next_action_date date,
  changed_by  uuid,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX osh_opp_idx ON opportunity_stage_history(opportunity_id, changed_at DESC);

-- Transitions (miroir TS : src/lib/domain/business.ts)
CREATE OR REPLACE FUNCTION app.opp_transition_ok(f app.opp_stage, t app.opp_stage) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT f = t OR (f, t) IN (
    ('detecte','qualifie'), ('detecte','abandonne'),
    ('qualifie','go_nogo'), ('qualifie','abandonne'),
    ('go_nogo','consultation'), ('go_nogo','chiffrage'), ('go_nogo','abandonne'),
    ('consultation','chiffrage'), ('consultation','abandonne'),
    ('chiffrage','consultation'), ('chiffrage','offre_envoyee'), ('chiffrage','abandonne'),
    ('offre_envoyee','negociation'), ('offre_envoyee','gagne'), ('offre_envoyee','perdu'), ('offre_envoyee','abandonne'),
    ('negociation','offre_envoyee'), ('negociation','gagne'), ('negociation','perdu'), ('negociation','abandonne')
  )
$$;

-- Motif obligatoire : décision Go/No-Go, perte, abandon.
CREATE OR REPLACE FUNCTION app.opp_reason_required(f app.opp_stage, t app.opp_stage) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$ SELECT f IS DISTINCT FROM t AND (f = 'go_nogo' OR t IN ('perdu','abandonne')) $$;

CREATE OR REPLACE FUNCTION app.opportunity_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE r text := NULLIF(trim(current_setting('app.reason', true)), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.converted_project_id IS NOT NULL OR NEW.go_decision IS NOT NULL THEN
      RAISE EXCEPTION 'champ fixé par le workflow' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.converted_project_id IS NOT NULL AND NEW.converted_project_id IS DISTINCT FROM OLD.converted_project_id THEN
    RAISE EXCEPTION 'opportunité déjà convertie' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.stage IS DISTINCT FROM OLD.stage THEN
    IF NOT app.opp_transition_ok(OLD.stage, NEW.stage) THEN
      RAISE EXCEPTION 'Transition interdite : % → %', OLD.stage, NEW.stage USING ERRCODE = 'check_violation';
    END IF;
    IF app.opp_reason_required(OLD.stage, NEW.stage) AND r IS NULL THEN
      RAISE EXCEPTION 'Motif obligatoire pour % → %', OLD.stage, NEW.stage USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.stage = 'go_nogo' THEN NEW.go_decision := CASE WHEN NEW.stage = 'abandonne' THEN 'no_go' ELSE 'go' END; END IF;
    IF NEW.stage IN ('perdu','abandonne','gagne') THEN NEW.outcome_reason := coalesce(r, NEW.outcome_reason); END IF;
  ELSIF NEW.go_decision IS DISTINCT FROM OLD.go_decision THEN
    RAISE EXCEPTION 'go_decision est fixée par la transition' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_opportunity_guard BEFORE INSERT OR UPDATE ON opportunities FOR EACH ROW EXECUTE FUNCTION app.opportunity_guard();

-- Historique des étapes (motif, propriétaire, prochaine action) — écrit par trigger, lecture seule pour l'application
CREATE OR REPLACE FUNCTION app.opportunity_history() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.stage IS DISTINCT FROM OLD.stage THEN
    INSERT INTO opportunity_stage_history (tenant_id, opportunity_id, from_stage, to_stage, reason, owner_id, next_action, next_action_date, changed_by)
    VALUES (NEW.tenant_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.stage END, NEW.stage,
            CASE WHEN TG_OP = 'INSERT' THEN 'création' ELSE NULLIF(trim(current_setting('app.reason', true)), '') END,
            NEW.owner_id, NEW.next_action, NEW.next_action_date, app.current_user_id());
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_opportunity_history AFTER INSERT OR UPDATE OF stage ON opportunities FOR EACH ROW EXECUTE FUNCTION app.opportunity_history();

-- Périmètre d'une opportunité (fonctions utilisées par les tables filles)
CREATE OR REPLACE FUNCTION app.opp_ok(t uuid, o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT EXISTS (SELECT 1 FROM opportunities op WHERE op.id = o AND op.tenant_id = t AND app.business_ok(t, op.legal_entity_id))
$$;
CREATE OR REPLACE FUNCTION app.opp_write_ok(t uuid, o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT EXISTS (SELECT 1 FROM opportunities op WHERE op.id = o AND op.tenant_id = t AND app.business_write_ok(t, op.legal_entity_id))
$$;

-- ---------------------------------------------------------------------------
-- Appel d'offres (0..1 par opportunité), dédupliqué par URL source et référence
-- ---------------------------------------------------------------------------
CREATE TABLE tenders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  reference   text,
  source_url  text,
  buyer_org_id uuid,
  country     char(2) CHECK (country ~ '^[A-Z]{2}$'),
  object      text NOT NULL CHECK (length(object) BETWEEN 1 AND 2000),
  funding     text,
  criteria    text,
  -- Date et heure limites locales de l'acheteur (date métier, pas un horodatage UTC)
  deadline_date date,
  deadline_time time,
  documents_note text,
  eligibility text NOT NULL DEFAULT 'a_analyser' CHECK (eligibility IN ('a_analyser','eligible','partiel','non_eligible')),
  eligibility_notes text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(reference) || ' ' || app.norm(object) || ' ' || app.norm(funding))) STORED,
  UNIQUE (tenant_id, id),
  UNIQUE (opportunity_id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, buyer_org_id) REFERENCES organizations(tenant_id, id)
);
CREATE UNIQUE INDEX tenders_url_uq ON tenders(tenant_id, lower(source_url)) WHERE source_url IS NOT NULL;
CREATE UNIQUE INDEX tenders_ref_uq ON tenders(tenant_id, lower(reference), coalesce(buyer_org_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE reference IS NOT NULL;
CREATE INDEX tenders_deadline_idx ON tenders(tenant_id, deadline_date);
CREATE INDEX tenders_search_idx ON tenders USING gin(search);

-- ---------------------------------------------------------------------------
-- Documents originaux (stockage privé ; métadonnées + empreinte pour dédoublonnage)
-- ---------------------------------------------------------------------------
CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  filename    text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  mime_type   text NOT NULL,
  size_bytes  integer NOT NULL CHECK (size_bytes > 0),
  sha256      char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, opportunity_id, id),
  UNIQUE (opportunity_id, sha256),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Consultations fournisseurs : consultation (lot) → lignes de besoin, fournisseurs consultés, devis
-- ---------------------------------------------------------------------------
CREATE TABLE rfqs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  lot         text,
  due_date    date,
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','envoyee','cloturee')),
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, opportunity_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX rfqs_opp_idx ON rfqs(opportunity_id);

CREATE TABLE requirements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  rfq_id      uuid NOT NULL,
  line_no     integer NOT NULL CHECK (line_no > 0),
  reference   text,
  designation text NOT NULL CHECK (length(designation) BETWEEN 1 AND 1000),
  quantity    numeric(18,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit        text,
  specs       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, opportunity_id, id),
  UNIQUE (rfq_id, line_no),
  FOREIGN KEY (tenant_id, opportunity_id, rfq_id) REFERENCES rfqs(tenant_id, opportunity_id, id) ON DELETE CASCADE
);

CREATE TABLE rfq_suppliers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  rfq_id      uuid NOT NULL,
  supplier_org_id uuid NOT NULL,
  contact_id  uuid,
  status      text NOT NULL DEFAULT 'a_envoyer' CHECK (status IN ('a_envoyer','envoyee','relancee','repondu','decline')),
  sent_on     date,
  last_reminder_on date,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (rfq_id, supplier_org_id),
  FOREIGN KEY (tenant_id, opportunity_id, rfq_id) REFERENCES rfqs(tenant_id, opportunity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supplier_org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts(tenant_id, id)
);

CREATE TABLE supplier_quotes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  rfq_id      uuid NOT NULL,
  supplier_org_id uuid NOT NULL,
  reference   text,
  quote_date  date,
  valid_until date,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- 1 unité de la devise du devis = fx_rate unités de la devise de l'opportunité (taux daté, sourcé)
  fx_rate     numeric(18,8) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_date     date,
  fx_source   text,
  incoterm    text,
  payment_terms text,
  delivery_weeks numeric(6,1) CHECK (delivery_weeks IS NULL OR delivery_weeks >= 0),
  warranty_months integer CHECK (warranty_months IS NULL OR warranty_months >= 0),
  training_included boolean NOT NULL DEFAULT false,
  after_sales text,
  freight_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (freight_amount >= 0),
  customs_rate_pct numeric(6,2) NOT NULL DEFAULT 0 CHECK (customs_rate_pct BETWEEN 0 AND 500),
  conformity  text NOT NULL DEFAULT 'a_verifier' CHECK (conformity IN ('a_verifier','conforme','partiel','non_conforme')),
  conformity_notes text,
  is_variant  boolean NOT NULL DEFAULT false,
  variant_label text,
  status      text NOT NULL DEFAULT 'recu' CHECK (status IN ('recu','retenu','ecarte')),
  source_kind text NOT NULL DEFAULT 'manuel' CHECK (source_kind IN ('manuel','xlsx','csv','pdf')),
  document_id uuid,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  CHECK (currency <> 'XXX'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, opportunity_id, id),
  FOREIGN KEY (tenant_id, opportunity_id, rfq_id) REFERENCES rfqs(tenant_id, opportunity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supplier_org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id, document_id) REFERENCES documents(tenant_id, opportunity_id, id)
);
CREATE INDEX supplier_quotes_rfq_idx ON supplier_quotes(rfq_id);
-- Un même fichier ne crée qu'un devis (réimport idempotent)
CREATE UNIQUE INDEX supplier_quotes_doc_uq ON supplier_quotes(rfq_id, document_id) WHERE document_id IS NOT NULL;

CREATE TABLE quote_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  quote_id    uuid NOT NULL,
  line_no     integer NOT NULL CHECK (line_no > 0),
  reference   text,
  designation text NOT NULL CHECK (length(designation) BETWEEN 1 AND 1000),
  quantity    numeric(18,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit        text,
  unit_price  numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  tax_rate_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate_pct BETWEEN 0 AND 100),
  is_option   boolean NOT NULL DEFAULT false,
  is_accessory boolean NOT NULL DEFAULT false,
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  source_row  integer CHECK (source_row IS NULL OR source_row > 0),
  source_text text,
  confidence  numeric(3,2) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, opportunity_id, id),
  UNIQUE (quote_id, line_no),
  FOREIGN KEY (tenant_id, opportunity_id, quote_id) REFERENCES supplier_quotes(tenant_id, opportunity_id, id) ON DELETE CASCADE
);

-- Rapprochement besoin ↔ ligne de devis (proposé → validé/rejeté par un humain)
CREATE TABLE comparison_matches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  requirement_id uuid NOT NULL,
  quote_line_id uuid NOT NULL,
  method      text NOT NULL CHECK (method IN ('reference','suggestion','manuel')),
  confidence  numeric(3,2) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  status      text NOT NULL DEFAULT 'propose' CHECK (status IN ('propose','valide','rejete')),
  validated_by uuid REFERENCES users(id),
  validated_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (requirement_id, quote_line_id),
  FOREIGN KEY (tenant_id, opportunity_id, requirement_id) REFERENCES requirements(tenant_id, opportunity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, opportunity_id, quote_line_id) REFERENCES quote_lines(tenant_id, opportunity_id, id) ON DELETE CASCADE,
  CHECK (status = 'propose' OR (validated_by IS NOT NULL AND validated_at IS NOT NULL))
);
-- Une ligne de devis n'est rattachée qu'à un seul besoin actif
CREATE UNIQUE INDEX comparison_matches_line_uq ON comparison_matches(quote_line_id) WHERE status <> 'rejete';

CREATE OR REPLACE FUNCTION app.match_validate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('valide','rejete') AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    NEW.validated_by := app.current_user_id();
    NEW.validated_at := now();
  ELSIF NEW.status = 'propose' THEN
    NEW.validated_by := NULL; NEW.validated_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_match_validate BEFORE INSERT OR UPDATE ON comparison_matches FOR EACH ROW EXECUTE FUNCTION app.match_validate();

-- ---------------------------------------------------------------------------
-- Offres : versions immuables une fois validées, lignes de chiffrage
-- ---------------------------------------------------------------------------
CREATE TABLE proposal_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  version_no  integer NOT NULL CHECK (version_no > 0),
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  validity_date date,
  notes       text,
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','validee','envoyee','remplacee')),
  total_cost  numeric(18,2),
  total_sale  numeric(18,2),
  validated_by uuid REFERENCES users(id),
  validated_at timestamptz,
  sent_on     date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, opportunity_id, id),
  UNIQUE (opportunity_id, version_no),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE,
  CHECK (status = 'brouillon' OR (validated_by IS NOT NULL AND validated_at IS NOT NULL AND total_cost IS NOT NULL AND total_sale IS NOT NULL))
);

CREATE TABLE proposal_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  version_id  uuid NOT NULL,
  line_no     integer NOT NULL CHECK (line_no > 0),
  category    text NOT NULL CHECK (category IN ('achat','fret','douane','mobilisation','personnel','risque','autre')),
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 1000),
  quantity    numeric(18,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_cost   numeric(18,4) NOT NULL CHECK (unit_cost >= 0),
  cost_currency char(3) NOT NULL CHECK (cost_currency ~ '^[A-Z]{3}$'),
  -- 1 unité de cost_currency = fx_rate unités de la devise de l'offre
  fx_rate     numeric(18,8) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  margin_pct  numeric(6,2) NOT NULL DEFAULT 0 CHECK (margin_pct > -100 AND margin_pct <= 1000),
  quote_line_id uuid,
  requirement_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (version_id, line_no),
  FOREIGN KEY (tenant_id, opportunity_id, version_id) REFERENCES proposal_versions(tenant_id, opportunity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, opportunity_id, quote_line_id) REFERENCES quote_lines(tenant_id, opportunity_id, id) ON DELETE SET NULL (quote_line_id),
  FOREIGN KEY (tenant_id, opportunity_id, requirement_id) REFERENCES requirements(tenant_id, opportunity_id, id) ON DELETE SET NULL (requirement_id)
);

-- Calcul de référence (le TS utilise la même formule : src/lib/domain/business.ts)
-- coût ligne = qté × coût unitaire × taux ; vente ligne = coût ligne × (1 + marge/100) ; arrondi au centime sur les totaux.
CREATE OR REPLACE FUNCTION app.proposal_totals(v uuid, OUT total_cost numeric, OUT total_sale numeric)
LANGUAGE sql STABLE AS $$
  SELECT round(coalesce(sum(quantity * unit_cost * fx_rate), 0), 2),
         round(coalesce(sum(quantity * unit_cost * fx_rate * (1 + margin_pct / 100)), 0), 2)
  FROM proposal_lines WHERE version_id = v
$$;

-- Versions : seules les transitions brouillon → validée → envoyée → remplacée sont permises ; une version
-- non brouillon est figée (contenu et lignes).
CREATE OR REPLACE FUNCTION app.proposal_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE tc numeric; ts numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'brouillon' THEN RAISE EXCEPTION 'Version validée immuable' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'brouillon' THEN RAISE EXCEPTION 'Une version est créée en brouillon' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'brouillon' AND NEW.status = 'validee' THEN
    IF NOT app.has_role('admin', 'direction') THEN
      RAISE EXCEPTION 'Validation d''offre réservée à la direction' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO tc, ts FROM app.proposal_totals(NEW.id);
    IF NOT EXISTS (SELECT 1 FROM proposal_lines WHERE version_id = NEW.id) THEN
      RAISE EXCEPTION 'Offre sans ligne' USING ERRCODE = 'check_violation';
    END IF;
    NEW.total_cost := tc; NEW.total_sale := ts;
    NEW.validated_by := app.current_user_id(); NEW.validated_at := now();
    RETURN NEW;
  END IF;
  IF OLD.status = 'brouillon' AND NEW.status = 'brouillon' THEN
    NEW.total_cost := NULL; NEW.total_sale := NULL; NEW.validated_by := NULL; NEW.validated_at := NULL;
    RETURN NEW;
  END IF;
  -- Version figée : seuls statut (envoyée/remplacée) et date d'envoi évoluent
  IF (OLD.status, NEW.status) NOT IN (('validee','envoyee'), ('validee','remplacee'), ('envoyee','remplacee'), ('validee','validee'), ('envoyee','envoyee'))
     OR (NEW.title, NEW.currency, NEW.validity_date, NEW.notes, NEW.total_cost, NEW.total_sale, NEW.validated_by, NEW.validated_at, NEW.version_no)
        IS DISTINCT FROM (OLD.title, OLD.currency, OLD.validity_date, OLD.notes, OLD.total_cost, OLD.total_sale, OLD.validated_by, OLD.validated_at, OLD.version_no) THEN
    RAISE EXCEPTION 'Version validée immuable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'envoyee' AND NEW.sent_on IS NULL THEN NEW.sent_on := current_date; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_proposal_version_guard BEFORE INSERT OR UPDATE OR DELETE ON proposal_versions FOR EACH ROW EXECUTE FUNCTION app.proposal_version_guard();

CREATE OR REPLACE FUNCTION app.proposal_line_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE vid uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM proposal_versions WHERE id = vid AND status <> 'brouillon')
     OR (TG_OP = 'UPDATE' AND OLD.version_id <> NEW.version_id AND EXISTS (SELECT 1 FROM proposal_versions WHERE id = OLD.version_id AND status <> 'brouillon')) THEN
    RAISE EXCEPTION 'Version validée immuable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER trg_proposal_line_guard BEFORE INSERT OR UPDATE OR DELETE ON proposal_lines FOR EACH ROW EXECUTE FUNCTION app.proposal_line_guard();

-- ---------------------------------------------------------------------------
-- Conversion opportunité gagnée → projet (une seule fois, atomique, sous RLS)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.convert_opportunity(p_opp uuid, p_hidden_tabs text[] DEFAULT '{}') RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, app AS $$
DECLARE
  o opportunities%ROWTYPE;
  pv proposal_versions%ROWTYPE;
  ent legal_entities%ROWTYPE;
  pid uuid := gen_random_uuid();
  pcode text;
  lots text;
BEGIN
  SELECT * INTO o FROM opportunities WHERE id = p_opp FOR UPDATE;
  IF NOT FOUND OR NOT app.business_write_ok(o.tenant_id, o.legal_entity_id) THEN
    RAISE EXCEPTION 'non autorisé' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF o.converted_project_id IS NOT NULL THEN RETURN o.converted_project_id; END IF;
  IF o.stage <> 'gagne' THEN RAISE EXCEPTION 'Seule une opportunité gagnée est convertible' USING ERRCODE = 'check_violation'; END IF;

  SELECT * INTO ent FROM legal_entities WHERE id = o.legal_entity_id;
  SELECT * INTO pv FROM proposal_versions WHERE opportunity_id = o.id AND status IN ('validee','envoyee')
    ORDER BY version_no DESC LIMIT 1;
  pcode := app.next_project_code(ent.code);
  SELECT string_agg(DISTINCT coalesce(lot, title), ', ') INTO lots FROM rfqs WHERE opportunity_id = o.id;

  INSERT INTO projects (id, tenant_id, code, title, legal_entity_id, client_org_id, project_type, country, manager_id,
                        currency, contract_ref, description, hidden_tabs)
  VALUES (pid, o.tenant_id, pcode, o.title, o.legal_entity_id, o.client_org_id, o.project_type, coalesce(o.country, ent.country),
          o.owner_id, coalesce(pv.currency, o.currency),
          CASE WHEN pv.id IS NOT NULL THEN o.code || ' v' || pv.version_no ELSE o.code END,
          o.description, coalesce(p_hidden_tabs, '{}'));

  INSERT INTO activities (tenant_id, project_id, kind, title, body)
  VALUES (o.tenant_id, pid, 'decision', 'Projet issu de l''opportunité ' || o.code,
          'Opportunité ' || o.code || ' gagnée' || coalesce(' : ' || o.outcome_reason, '') || '.'
          || CASE WHEN pv.id IS NOT NULL THEN E'\nOffre v' || pv.version_no || ' — vente ' || pv.total_sale || ' ' || pv.currency
               || ' / coût ' || pv.total_cost || ' ' || pv.currency ELSE E'\nAucune offre validée.' END
          || coalesce(E'\nLots : ' || lots, ''));

  UPDATE opportunities SET converted_project_id = pid, converted_at = now() WHERE id = o.id;
  RETURN pid;
END $$;
GRANT EXECUTE ON FUNCTION app.convert_opportunity(uuid, text[]) TO app_authenticated;

-- ---------------------------------------------------------------------------
-- Triggers standards, audit, RLS
-- ---------------------------------------------------------------------------
SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY[
  'opportunities','tenders','documents','rfqs','requirements','rfq_suppliers','supplier_quotes','quote_lines',
  'comparison_matches','proposal_versions','proposal_lines'
]) AS t;

ALTER TABLE opportunities ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON opportunities TO app_authenticated;
CREATE POLICY opp_select ON opportunities FOR SELECT TO app_authenticated USING (app.business_ok(tenant_id, legal_entity_id));
CREATE POLICY opp_insert ON opportunities FOR INSERT TO app_authenticated WITH CHECK (app.business_write_ok(tenant_id, legal_entity_id));
CREATE POLICY opp_update ON opportunities FOR UPDATE TO app_authenticated
  USING (app.business_write_ok(tenant_id, legal_entity_id)) WITH CHECK (app.business_write_ok(tenant_id, legal_entity_id));

ALTER TABLE opportunity_stage_history ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON opportunity_stage_history TO app_authenticated;
CREATE POLICY osh_select ON opportunity_stage_history FOR SELECT TO app_authenticated USING (app.opp_ok(tenant_id, opportunity_id));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenders','documents','rfqs','requirements','rfq_suppliers','supplier_quotes','quote_lines',
                           'comparison_matches','proposal_versions','proposal_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_authenticated', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (app.opp_ok(tenant_id, opportunity_id))', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (app.opp_write_ok(tenant_id, opportunity_id))', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (app.opp_write_ok(tenant_id, opportunity_id)) WITH CHECK (app.opp_write_ok(tenant_id, opportunity_id))', t || '_update', t);
  END LOOP;
  -- Suppression autorisée uniquement pour les éléments de travail (jamais opportunités, documents, versions validées)
  FOREACH t IN ARRAY ARRAY['requirements','rfq_suppliers','supplier_quotes','quote_lines','comparison_matches','proposal_versions','proposal_lines'] LOOP
    EXECUTE format('GRANT DELETE ON %I TO app_authenticated', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_authenticated USING (app.opp_write_ok(tenant_id, opportunity_id))', t || '_delete', t);
  END LOOP;
END $$;

GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_authenticated;
