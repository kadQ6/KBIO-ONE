-- Paie et consultants détaillés par personne et par projet (2026-12-09, demande utilisateur).
-- 1. payroll_lines : détail d'un versement de paie par salarié (brut, charges patronales, autres coûts, net versé facultatif).
--    Seuls les salariés de l'entité du versement y figurent. La répartition par projet découle des affectations RH du mois (hr_allocations) :
--    aucune saisie en double. Le montant du versement reste le montant à décaisser (nets + charges) ; l'écart avec le coût ventilé est affiché.
-- 2. invoice_people : rattachement d'une facture fournisseur à l'intervenant externe (consultant, sous-traitant) qu'elle rémunère.
--    Table séparée : une facture validée reste immuable, le rattachement se corrige sans la modifier.
-- Données sensibles : admin, direction, finance uniquement (app.hr_admin), comme la paie.

CREATE TABLE payroll_lines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id           uuid NOT NULL,
  legal_entity_id  uuid NOT NULL,
  person_id        uuid NOT NULL,
  gross_salary     numeric(18,2) NOT NULL DEFAULT 0 CHECK (gross_salary >= 0),
  employer_charges numeric(18,2) NOT NULL DEFAULT 0 CHECK (employer_charges >= 0),
  other_costs      numeric(18,2) NOT NULL DEFAULT 0 CHECK (other_costs >= 0),
  total_cost       numeric(18,2) GENERATED ALWAYS AS (gross_salary + employer_charges + other_costs) STORED,
  net_pay          numeric(18,2) CHECK (net_pay >= 0),
  notes            text CHECK (length(notes) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  version          integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (run_id, person_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_runs(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES hr_people(tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id)
);
CREATE INDEX payroll_lines_person_idx ON payroll_lines (person_id);

CREATE OR REPLACE FUNCTION app.payroll_line_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE r payroll_runs%ROWTYPE; emp uuid;
BEGIN
  SELECT * INTO r FROM payroll_runs WHERE id = NEW.run_id;
  NEW.legal_entity_id := r.legal_entity_id;
  SELECT employer_entity_id INTO emp FROM hr_people WHERE id = NEW.person_id;
  IF emp IS DISTINCT FROM r.legal_entity_id THEN
    RAISE EXCEPTION 'Seuls les salariés de l''entité figurent sur sa paie (consultants : rattacher leurs factures)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_payroll_line_guard BEFORE INSERT OR UPDATE ON payroll_lines FOR EACH ROW EXECUTE FUNCTION app.payroll_line_guard();
SELECT app.install_standard_triggers('payroll_lines');

ALTER TABLE payroll_lines ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON payroll_lines TO app_authenticated;
CREATE POLICY payroll_lines_all ON payroll_lines FOR ALL TO app_authenticated
  USING (app.entity_ok(tenant_id, legal_entity_id) AND app.hr_admin())
  WITH CHECK (app.entity_ok(tenant_id, legal_entity_id) AND app.has_role('admin', 'finance'));

CREATE TABLE invoice_people (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id  uuid NOT NULL,
  person_id   uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (invoice_id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES hr_people(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX invoice_people_person_idx ON invoice_people (person_id);

CREATE OR REPLACE FUNCTION app.invoice_people_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM invoices WHERE id = NEW.invoice_id AND direction = 'fournisseur') THEN
    RAISE EXCEPTION 'Seule une facture fournisseur se rattache à un intervenant' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM hr_people WHERE id = NEW.person_id AND employer_entity_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Un salarié est payé par la paie, pas par facture' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_invoice_people_guard BEFORE INSERT OR UPDATE ON invoice_people FOR EACH ROW EXECUTE FUNCTION app.invoice_people_guard();
SELECT app.install_standard_triggers('invoice_people');

ALTER TABLE invoice_people ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_people TO app_authenticated;
CREATE POLICY invoice_people_all ON invoice_people FOR ALL TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.hr_admin() AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_id))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.has_role('admin', 'finance') AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_id));
