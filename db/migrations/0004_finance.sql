-- Lot 3 : finances de pilotage (pas de comptabilité réglementaire).
-- Chaque pièce conserve montant original, devise, taux daté (source) et montant converti en devise projet.

-- ---------------------------------------------------------------------------
-- Droits
-- ---------------------------------------------------------------------------
-- Lecture finance projet : direction/finance/admin dans leur périmètre, ou responsable du projet
CREATE OR REPLACE FUNCTION app.fin_read(t uuid, p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.project_ok(t, p) AND (app.has_role('admin', 'direction', 'finance') OR app.project_manage_ok(t, p))
$$;
CREATE OR REPLACE FUNCTION app.fin_write(t uuid, p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.project_ok(t, p) AND app.has_role('admin', 'finance')
$$;
-- Achats : lecture élargie (hors technicien), demande par le chef de projet, approbation direction/finance
CREATE OR REPLACE FUNCTION app.pur_read(t uuid, p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.project_ok(t, p) AND app.has_role('admin', 'direction', 'chef_projet', 'finance', 'lecture')
$$;
CREATE OR REPLACE FUNCTION app.pur_write(t uuid, p uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.project_ok(t, p) AND (app.has_role('admin', 'direction', 'finance') OR (app.has_role('chef_projet') AND app.project_write_ok(t, p)))
$$;
CREATE OR REPLACE FUNCTION app.bank_ok(t uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.entity_ok(t, e) AND app.has_role('admin', 'direction', 'finance')
$$;

-- ---------------------------------------------------------------------------
-- Clôtures mensuelles (par entité) : toute écriture datée dans un mois clos est refusée
-- ---------------------------------------------------------------------------
CREATE TABLE period_closures (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  month       date NOT NULL CHECK (extract(day FROM month) = 1),
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (legal_entity_id, month),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id)
);

CREATE OR REPLACE FUNCTION app.assert_period_open(e uuid, d date) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF d IS NOT NULL AND EXISTS (SELECT 1 FROM period_closures WHERE legal_entity_id = e AND month = date_trunc('month', d)::date) THEN
    RAISE EXCEPTION 'Période clôturée (%)', to_char(d, 'YYYY-MM') USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app.project_entity(p uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$ SELECT legal_entity_id FROM projects WHERE id = p $$;

-- Garde générique : colonne de date passée en argument du trigger ; entité via project_id ou legal_entity_id
CREATE OR REPLACE FUNCTION app.period_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE col text := TG_ARGV[0]; o jsonb; n jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    o := to_jsonb(OLD);
    PERFORM app.assert_period_open(coalesce((o->>'legal_entity_id')::uuid, app.project_entity((o->>'project_id')::uuid)), (o->>col)::date);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    n := to_jsonb(NEW);
    PERFORM app.assert_period_open(coalesce((n->>'legal_entity_id')::uuid, app.project_entity((n->>'project_id')::uuid)), (n->>col)::date);
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;

-- ---------------------------------------------------------------------------
-- Contrats / avenants
-- ---------------------------------------------------------------------------
CREATE TABLE contracts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  kind        text NOT NULL DEFAULT 'contrat' CHECK (kind IN ('contrat','avenant')),
  reference   text NOT NULL CHECK (length(reference) BETWEEN 1 AND 200),
  title       text,
  client_org_id uuid,
  signed_on   date,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_ht   numeric(18,2) NOT NULL,
  fx_rate     numeric(20,10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_date     date,
  fx_source   text,
  amount_project numeric(18,2) GENERATED ALWAYS AS (round(amount_ht * fx_rate, 2)) STORED,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (kind = 'avenant' OR amount_ht >= 0),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES organizations(tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Budgets (révisions ; une révision validée est immuable)
-- ---------------------------------------------------------------------------
CREATE TABLE budgets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  revision_no integer NOT NULL CHECK (revision_no >= 0),
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','valide')),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  source_proposal_version_id uuid,
  reason      text,
  validated_by uuid REFERENCES users(id),
  validated_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (project_id, revision_no),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE budget_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  budget_id   uuid NOT NULL,
  category    text NOT NULL CHECK (category IN ('equipement','transport','douane','installation','personnel','sous_traitance','mobilisation','risque','autre')),
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 500),
  amount      numeric(18,2) NOT NULL CHECK (amount >= 0),
  month       date CHECK (month IS NULL OR extract(day FROM month) = 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, budget_id) REFERENCES budgets(tenant_id, id) ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION app.budget_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'valide' THEN RAISE EXCEPTION 'Budget validé immuable' USING ERRCODE = 'check_violation'; END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER trg_budget_guard BEFORE UPDATE OR DELETE ON budgets FOR EACH ROW EXECUTE FUNCTION app.budget_guard();

CREATE OR REPLACE FUNCTION app.budget_line_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM budgets WHERE id = coalesce(NEW.budget_id, OLD.budget_id) AND status = 'valide') THEN
    RAISE EXCEPTION 'Budget validé immuable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER trg_budget_line_guard BEFORE INSERT OR UPDATE OR DELETE ON budget_lines FOR EACH ROW EXECUTE FUNCTION app.budget_line_guard();

-- ---------------------------------------------------------------------------
-- Achats : demande → approbation → commande → réception
-- ---------------------------------------------------------------------------
CREATE TABLE purchase_orders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  supplier_org_id uuid NOT NULL,
  reference   text NOT NULL CHECK (length(reference) BETWEEN 1 AND 100),
  status      text NOT NULL DEFAULT 'demande' CHECK (status IN ('demande','approuvee','envoyee','recue_partielle','recue','annulee')),
  ordered_on  date,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fx_rate     numeric(20,10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_date     date,
  fx_source   text,
  budget_category text CHECK (budget_category IN ('equipement','transport','douane','installation','personnel','sous_traitance','mobilisation','risque','autre')),
  source_quote_id uuid,
  notes       text,
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reference),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supplier_org_id) REFERENCES organizations(tenant_id, id)
);

CREATE TABLE po_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  po_id       uuid NOT NULL,
  line_no     integer NOT NULL CHECK (line_no > 0),
  designation text NOT NULL CHECK (length(designation) BETWEEN 1 AND 1000),
  quantity    numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit        text,
  unit_price  numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  tax_pct     numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_pct BETWEEN 0 AND 100),
  received_qty numeric(18,4) NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (po_id, line_no),
  CHECK (received_qty <= quantity),
  FOREIGN KEY (tenant_id, po_id) REFERENCES purchase_orders(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE receipts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  po_line_id  uuid NOT NULL,
  received_on date NOT NULL,
  quantity    numeric(18,4) NOT NULL CHECK (quantity > 0),
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, po_line_id) REFERENCES po_lines(tenant_id, id) ON DELETE CASCADE
);

-- Transitions de commande ; approbation réservée à admin/direction/finance ; lignes figées après approbation
CREATE OR REPLACE FUNCTION app.po_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'demande' THEN RAISE EXCEPTION 'Seule une demande peut être supprimée' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'demande' THEN RAISE EXCEPTION 'Une commande commence au statut demande' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (OLD.status, NEW.status) IN (('demande','approuvee'), ('demande','annulee'), ('approuvee','envoyee'), ('approuvee','annulee'),
        ('envoyee','annulee'), ('envoyee','recue_partielle'), ('envoyee','recue'), ('recue_partielle','recue'), ('approuvee','demande'),
        ('recue','recue_partielle'), ('recue_partielle','envoyee')) THEN
      RAISE EXCEPTION 'Transition de commande interdite : % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status IN ('approuvee','envoyee') AND OLD.status IN ('demande','approuvee') AND NOT app.has_role('admin','direction','finance') THEN
      RAISE EXCEPTION 'Approbation réservée à la direction ou à la finance' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'approuvee' THEN NEW.approved_by := app.current_user_id(); NEW.approved_at := now(); END IF;
    IF NEW.status = 'annulee' AND EXISTS (SELECT 1 FROM po_lines WHERE po_id = NEW.id AND received_qty > 0) THEN
      RAISE EXCEPTION 'Commande déjà réceptionnée : annulation impossible' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status NOT IN ('demande') AND (NEW.currency, NEW.fx_rate, NEW.supplier_org_id, NEW.project_id) IS DISTINCT FROM (OLD.currency, OLD.fx_rate, OLD.supplier_org_id, OLD.project_id) THEN
    RAISE EXCEPTION 'Commande approuvée : fournisseur, devise et taux figés' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_po_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION app.po_guard();

CREATE OR REPLACE FUNCTION app.po_line_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM purchase_orders WHERE id = coalesce(NEW.po_id, OLD.po_id);
  -- received_qty est maintenu par les réceptions (seule mise à jour autorisée après approbation)
  IF TG_OP = 'UPDATE' AND (NEW.quantity, NEW.unit_price, NEW.tax_pct, NEW.designation, NEW.line_no) IS NOT DISTINCT FROM (OLD.quantity, OLD.unit_price, OLD.tax_pct, OLD.designation, OLD.line_no) THEN
    RETURN NEW;
  END IF;
  IF s <> 'demande' THEN RAISE EXCEPTION 'Commande approuvée : lignes figées' USING ERRCODE = 'check_violation'; END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER trg_po_line_guard BEFORE INSERT OR UPDATE OR DELETE ON po_lines FOR EACH ROW EXECUTE FUNCTION app.po_line_guard();

-- Réception : contrôle quantité (≤ reste à recevoir), mise à jour ligne et statut commande
CREATE OR REPLACE FUNCTION app.receipt_apply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE l po_lines%ROWTYPE; s text; d numeric; po uuid;
BEGIN
  SELECT * INTO l FROM po_lines WHERE id = coalesce(NEW.po_line_id, OLD.po_line_id) FOR UPDATE;
  SELECT status INTO s FROM purchase_orders WHERE id = l.po_id FOR UPDATE;
  po := l.po_id;
  d := coalesce(NEW.quantity, 0) - coalesce(OLD.quantity, 0);
  IF TG_OP = 'INSERT' AND s NOT IN ('envoyee','recue_partielle') THEN
    RAISE EXCEPTION 'Réception impossible : commande non envoyée' USING ERRCODE = 'check_violation';
  END IF;
  IF l.received_qty + d > l.quantity THEN
    RAISE EXCEPTION 'Quantité reçue supérieure à la quantité commandée' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE po_lines SET received_qty = received_qty + d WHERE id = l.id;
  UPDATE purchase_orders SET status = CASE
      WHEN NOT EXISTS (SELECT 1 FROM po_lines WHERE po_id = po AND received_qty < quantity) THEN 'recue'
      WHEN EXISTS (SELECT 1 FROM po_lines WHERE po_id = po AND received_qty > 0) THEN 'recue_partielle'
      ELSE 'envoyee' END
    WHERE id = po AND status IN ('envoyee','recue_partielle','recue');
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER trg_receipt_apply AFTER INSERT OR UPDATE OR DELETE ON receipts FOR EACH ROW EXECUTE FUNCTION app.receipt_apply();

-- ---------------------------------------------------------------------------
-- Factures client / fournisseur et avoirs
-- ---------------------------------------------------------------------------
CREATE TABLE invoices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  direction   text NOT NULL CHECK (direction IN ('client','fournisseur')),
  kind        text NOT NULL DEFAULT 'facture' CHECK (kind IN ('facture','avoir')),
  org_id      uuid NOT NULL,
  po_id       uuid,
  credited_invoice_id uuid,
  number      text NOT NULL CHECK (length(number) BETWEEN 1 AND 100),
  issue_date  date NOT NULL,
  due_date    date,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_ht   numeric(18,2) NOT NULL CHECK (amount_ht >= 0),
  tax_amount  numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  amount_ttc  numeric(18,2) GENERATED ALWAYS AS (amount_ht + tax_amount) STORED,
  fx_rate     numeric(20,10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_date     date,
  fx_source   text,
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','validee','annulee')),
  document_id uuid,
  notes       text,
  validated_by uuid REFERENCES users(id),
  validated_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, direction, org_id, number),
  CHECK (po_id IS NULL OR direction = 'fournisseur'),
  CHECK ((kind = 'avoir') = (credited_invoice_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, po_id) REFERENCES purchase_orders(tenant_id, id),
  FOREIGN KEY (tenant_id, credited_invoice_id) REFERENCES invoices(tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
CREATE INDEX invoices_project_idx ON invoices(project_id, direction);

CREATE OR REPLACE FUNCTION app.invoice_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE c invoices%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'brouillon' THEN RAISE EXCEPTION 'Facture validée : suppression impossible (annuler ou émettre un avoir)' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.credited_invoice_id IS NOT NULL THEN
    SELECT * INTO c FROM invoices WHERE id = NEW.credited_invoice_id;
    IF c.id IS NULL OR c.kind <> 'facture' OR c.direction <> NEW.direction OR c.org_id <> NEW.org_id OR c.currency <> NEW.currency OR c.project_id <> NEW.project_id THEN
      RAISE EXCEPTION 'Avoir incohérent avec la facture d''origine' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.po_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchase_orders WHERE id = NEW.po_id AND project_id = NEW.project_id AND supplier_org_id = NEW.org_id AND currency = NEW.currency) THEN
    RAISE EXCEPTION 'Commande incohérente (projet, fournisseur ou devise)' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'brouillon' THEN
    IF NOT (OLD.status = 'validee' AND NEW.status = 'annulee')
       OR (NEW.amount_ht, NEW.tax_amount, NEW.currency, NEW.fx_rate, NEW.issue_date, NEW.project_id, NEW.org_id, NEW.number)
          IS DISTINCT FROM (OLD.amount_ht, OLD.tax_amount, OLD.currency, OLD.fx_rate, OLD.issue_date, OLD.project_id, OLD.org_id, OLD.number) THEN
      RAISE EXCEPTION 'Facture validée immuable (seule l''annulation sans paiement est possible)' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM payment_allocations WHERE invoice_id = OLD.id) OR EXISTS (SELECT 1 FROM invoices WHERE credited_invoice_id = OLD.id AND status = 'validee') THEN
      RAISE EXCEPTION 'Facture réglée ou créditée : annulation impossible' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'validee' AND (TG_OP = 'INSERT' OR OLD.status = 'brouillon') THEN
    NEW.validated_by := app.current_user_id(); NEW.validated_at := now();
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Paiements, avances et affectations
-- ---------------------------------------------------------------------------
CREATE TABLE bank_accounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  bank        text,
  account_ref text,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  opening_balance numeric(18,2) NOT NULL DEFAULT 0,
  opening_date date NOT NULL,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id)
);

CREATE TABLE payments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  direction   text NOT NULL CHECK (direction IN ('encaissement','decaissement')),
  org_id      uuid NOT NULL,
  paid_on     date NOT NULL,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  method      text CHECK (method IN ('virement','cheque','especes','carte','compensation','autre')),
  reference   text,
  bank_account_id uuid,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id),
  FOREIGN KEY (tenant_id, org_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_accounts(tenant_id, id)
);

CREATE TABLE payment_allocations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  payment_id  uuid NOT NULL,
  invoice_id  uuid NOT NULL,
  amount      numeric(18,2) NOT NULL CHECK (amount > 0),
  fx_rate     numeric(20,10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_date     date,
  fx_source   text,
  amount_project numeric(18,2) GENERATED ALWAYS AS (round(amount * fx_rate, 2)) STORED,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (payment_id, invoice_id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payments(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id)
);

CREATE TRIGGER trg_invoice_guard BEFORE INSERT OR UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION app.invoice_guard();

-- Affectation : même devise, sens cohérent, facture validée, pas de dépassement (ni du paiement ni du solde facture)
CREATE OR REPLACE FUNCTION app.allocation_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE p payments%ROWTYPE; i invoices%ROWTYPE; used numeric; credited numeric;
BEGIN
  SELECT * INTO p FROM payments WHERE id = NEW.payment_id FOR UPDATE;
  SELECT * INTO i FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;
  IF i.status <> 'validee' OR i.kind <> 'facture' THEN RAISE EXCEPTION 'Affectation à une facture validée uniquement' USING ERRCODE = 'check_violation'; END IF;
  IF p.currency <> i.currency THEN RAISE EXCEPTION 'Devise du paiement différente de la facture' USING ERRCODE = 'check_violation'; END IF;
  IF (p.direction = 'encaissement') <> (i.direction = 'client') OR p.org_id <> i.org_id THEN
    RAISE EXCEPTION 'Paiement et facture incohérents (sens ou tiers)' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(amount), 0) INTO used FROM payment_allocations WHERE payment_id = p.id AND id <> NEW.id;
  IF used + NEW.amount > p.amount THEN RAISE EXCEPTION 'Affectation supérieure au montant du paiement' USING ERRCODE = 'check_violation'; END IF;
  SELECT coalesce(sum(amount), 0) INTO used FROM payment_allocations WHERE invoice_id = i.id AND id <> NEW.id;
  SELECT coalesce(sum(amount_ttc), 0) INTO credited FROM invoices WHERE credited_invoice_id = i.id AND status = 'validee';
  IF used + NEW.amount > i.amount_ttc - credited THEN RAISE EXCEPTION 'Affectation supérieure au reste dû de la facture' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_allocation_guard BEFORE INSERT OR UPDATE ON payment_allocations FOR EACH ROW EXECUTE FUNCTION app.allocation_guard();

-- ---------------------------------------------------------------------------
-- Notes de frais
-- ---------------------------------------------------------------------------
CREATE TABLE expenses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  employee_id uuid REFERENCES users(id),
  spent_on    date NOT NULL,
  category    text NOT NULL CHECK (category IN ('transport','hebergement','repas','materiel','autre')),
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 500),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_ttc  numeric(18,2) NOT NULL CHECK (amount_ttc >= 0),
  tax_amount  numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0 AND tax_amount <= amount_ttc),
  fx_rate     numeric(20,10) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_date     date,
  fx_source   text,
  status      text NOT NULL DEFAULT 'soumise' CHECK (status IN ('soumise','approuvee','remboursee','rejetee')),
  reimbursed_on date,
  document_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Banque : relevés importés (dédoublonnés) et rapprochement validé manuellement
-- ---------------------------------------------------------------------------
CREATE TABLE bank_transactions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  bank_account_id uuid NOT NULL,
  booked_on   date NOT NULL,
  amount      numeric(18,2) NOT NULL CHECK (amount <> 0),
  label       text NOT NULL,
  reference   text,
  dedupe_key  text NOT NULL,
  payment_id  uuid UNIQUE,
  reconciled_by uuid REFERENCES users(id),
  reconciled_at timestamptz,
  document_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (bank_account_id, dedupe_key),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_accounts(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payments(tenant_id, id) ON DELETE SET NULL (payment_id)
);

-- Rapprochement : même compte/devise, même sens et même montant
CREATE OR REPLACE FUNCTION app.reconcile_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE p payments%ROWTYPE; a bank_accounts%ROWTYPE;
BEGIN
  IF NEW.payment_id IS NULL OR NEW.payment_id IS NOT DISTINCT FROM OLD.payment_id THEN RETURN NEW; END IF;
  SELECT * INTO p FROM payments WHERE id = NEW.payment_id;
  SELECT * INTO a FROM bank_accounts WHERE id = NEW.bank_account_id;
  IF p.currency <> a.currency OR p.legal_entity_id <> a.legal_entity_id
     OR (CASE WHEN p.direction = 'encaissement' THEN p.amount ELSE -p.amount END) <> NEW.amount THEN
    RAISE EXCEPTION 'Rapprochement incohérent (montant, sens, devise ou entité)' USING ERRCODE = 'check_violation';
  END IF;
  NEW.reconciled_by := app.current_user_id(); NEW.reconciled_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_reconcile_guard BEFORE UPDATE ON bank_transactions FOR EACH ROW EXECUTE FUNCTION app.reconcile_guard();

-- Clôtures appliquées aux pièces datées
CREATE TRIGGER trg_period_invoices BEFORE INSERT OR UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION app.period_guard('issue_date');
CREATE TRIGGER trg_period_payments BEFORE INSERT OR UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION app.period_guard('paid_on');
CREATE TRIGGER trg_period_expenses BEFORE INSERT OR UPDATE OR DELETE ON expenses FOR EACH ROW EXECUTE FUNCTION app.period_guard('spent_on');
CREATE OR REPLACE FUNCTION app.allocation_period_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE p payments%ROWTYPE;
BEGIN
  SELECT * INTO p FROM payments WHERE id = coalesce(NEW.payment_id, OLD.payment_id);
  PERFORM app.assert_period_open(p.legal_entity_id, p.paid_on);
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER trg_period_allocations BEFORE INSERT OR UPDATE OR DELETE ON payment_allocations FOR EACH ROW EXECUTE FUNCTION app.allocation_period_guard();

-- ---------------------------------------------------------------------------
-- Triggers standards et RLS
-- ---------------------------------------------------------------------------
SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY[
  'period_closures','contracts','budgets','budget_lines','purchase_orders','po_lines','receipts','invoices','bank_accounts',
  'payments','payment_allocations','expenses','bank_transactions'
]) AS t;

CREATE OR REPLACE FUNCTION app.po_project(p uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT project_id FROM purchase_orders WHERE id = p $$;
CREATE OR REPLACE FUNCTION app.po_line_project(x uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT o.project_id FROM po_lines l JOIN purchase_orders o ON o.id = l.po_id WHERE l.id = x $$;
CREATE OR REPLACE FUNCTION app.budget_project(b uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT project_id FROM budgets WHERE id = b $$;
CREATE OR REPLACE FUNCTION app.invoice_project(i uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT project_id FROM invoices WHERE id = i $$;
CREATE OR REPLACE FUNCTION app.payment_entity(p uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT legal_entity_id FROM payments WHERE id = p $$;
CREATE OR REPLACE FUNCTION app.account_entity(a uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS
$$ SELECT legal_entity_id FROM bank_accounts WHERE id = a $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('contracts',       'app.fin_read(tenant_id, project_id)',                         'app.fin_write(tenant_id, project_id)'),
    ('budgets',         'app.fin_read(tenant_id, project_id)',                         'app.fin_write(tenant_id, project_id)'),
    ('budget_lines',    'app.fin_read(tenant_id, app.budget_project(budget_id))',      'app.fin_write(tenant_id, app.budget_project(budget_id))'),
    ('invoices',        'app.fin_read(tenant_id, project_id)',                         'app.fin_write(tenant_id, project_id)'),
    ('expenses',        'app.fin_read(tenant_id, project_id)',                         'app.fin_write(tenant_id, project_id)'),
    ('purchase_orders', 'app.pur_read(tenant_id, project_id)',                         'app.pur_write(tenant_id, project_id)'),
    ('po_lines',        'app.pur_read(tenant_id, app.po_project(po_id))',              'app.pur_write(tenant_id, app.po_project(po_id))'),
    ('receipts',        'app.pur_read(tenant_id, app.po_line_project(po_line_id))',    'app.pur_write(tenant_id, app.po_line_project(po_line_id))'),
    ('payments',        'app.bank_ok(tenant_id, legal_entity_id)',                     'app.bank_ok(tenant_id, legal_entity_id) AND app.has_role(''admin'',''finance'')'),
    ('payment_allocations', 'app.fin_read(tenant_id, app.invoice_project(invoice_id))', 'app.fin_write(tenant_id, app.invoice_project(invoice_id))'),
    ('bank_accounts',   'app.bank_ok(tenant_id, legal_entity_id)',                     'app.bank_ok(tenant_id, legal_entity_id) AND app.has_role(''admin'',''finance'')'),
    ('bank_transactions', 'app.bank_ok(tenant_id, app.account_entity(bank_account_id))', 'app.bank_ok(tenant_id, app.account_entity(bank_account_id)) AND app.has_role(''admin'',''finance'')'),
    ('period_closures', 'app.bank_ok(tenant_id, legal_entity_id)',                     'app.bank_ok(tenant_id, legal_entity_id) AND app.has_role(''admin'',''finance'')')
  ) AS v(tbl, rd, wr) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_authenticated', r.tbl);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (%s)', r.tbl || '_select', r.tbl, r.rd);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (%s)', r.tbl || '_insert', r.tbl, r.wr);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (%s) WITH CHECK (%s)', r.tbl || '_update', r.tbl, r.wr, r.wr);
    EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_authenticated USING (%s)', r.tbl || '_delete', r.tbl, r.wr);
  END LOOP;
END $$;
-- Clôtures : pas de réouverture par l'application (corrections par avoir / écriture datée sur période ouverte)
REVOKE UPDATE, DELETE ON period_closures FROM app_authenticated;

-- Offre validée à l'origine d'un projet, lisible par qui lit les finances du projet (initialisation du budget)
CREATE OR REPLACE FUNCTION app.project_source_offer(p uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT jsonb_build_object('version', to_jsonb(v), 'lines', coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM proposal_lines l WHERE l.version_id = v.id), '[]'::jsonb))
  FROM projects pr JOIN proposal_versions v ON v.id = pr.source_proposal_version_id AND v.status = 'validee'
  WHERE pr.id = p AND app.fin_read(pr.tenant_id, pr.id)
$$;
GRANT EXECUTE ON FUNCTION app.project_source_offer(uuid) TO app_authenticated;
