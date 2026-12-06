-- Paie (2026-12-06, retour utilisateur) : un bulletin / versement de paie n'est ni une facture fournisseur, ni une ligne de commande,
-- ni une organisation. Versements de paie par entité et par mois (montant à décaisser : nets + charges), paiements de paie,
-- rapprochement bancaire. Coût projet : inchangé, par le module RH (affectations × coût mensuel) — pas de double comptage.
-- Données sensibles : admin, direction, finance uniquement (app.hr_admin).

CREATE TABLE payroll_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  period          date NOT NULL CHECK (period = date_trunc('month', period)::date),
  reference       text NOT NULL CHECK (length(reference) BETWEEN 1 AND 100),
  label           text CHECK (length(label) <= 300),
  currency        char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount          numeric(18,2) NOT NULL CHECK (amount >= 0),
  due_date        date,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, reference),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id)
);
CREATE INDEX payroll_runs_period_idx ON payroll_runs (tenant_id, period DESC);

CREATE TABLE payroll_payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id          uuid NOT NULL,
  legal_entity_id uuid NOT NULL,
  paid_on         date NOT NULL,
  amount          numeric(18,2) NOT NULL CHECK (amount > 0),
  method          text CHECK (method IN ('virement','cheque','especes','carte','compensation','autre')),
  reference       text,
  bank_account_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payroll_runs(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_accounts(tenant_id, id)
);
CREATE INDEX payroll_payments_run_idx ON payroll_payments (run_id);

-- Rapprochement bancaire d'un paiement de paie (exclusif avec un paiement tiers)
ALTER TABLE bank_transactions ADD COLUMN payroll_payment_id uuid UNIQUE,
  ADD FOREIGN KEY (tenant_id, payroll_payment_id) REFERENCES payroll_payments(tenant_id, id) ON DELETE SET NULL (payroll_payment_id),
  ADD CHECK (payment_id IS NULL OR payroll_payment_id IS NULL);

-- Entité du paiement = entité du versement ; total payé ≤ montant ; versement : montant ≥ déjà payé
CREATE OR REPLACE FUNCTION app.payroll_payment_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE r payroll_runs%ROWTYPE; paid numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM bank_transactions WHERE payroll_payment_id = OLD.id) THEN
      RAISE EXCEPTION 'Paiement rapproché en banque : annulez d''abord le rapprochement' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  SELECT * INTO r FROM payroll_runs WHERE id = NEW.run_id FOR UPDATE;
  NEW.legal_entity_id := r.legal_entity_id;
  SELECT coalesce(sum(amount), 0) INTO paid FROM payroll_payments WHERE run_id = NEW.run_id AND id <> NEW.id;
  IF paid + NEW.amount > r.amount THEN RAISE EXCEPTION 'Paiement supérieur au reste à payer de la paie' USING ERRCODE = 'check_violation'; END IF;
  IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM bank_transactions WHERE payroll_payment_id = OLD.id)
     AND (NEW.paid_on, NEW.amount, NEW.bank_account_id) IS DISTINCT FROM (OLD.paid_on, OLD.amount, OLD.bank_account_id) THEN
    RAISE EXCEPTION 'Paiement rapproché en banque : annulez d''abord le rapprochement' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_payroll_payment_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_payments FOR EACH ROW EXECUTE FUNCTION app.payroll_payment_guard();
CREATE TRIGGER trg_period_payroll_payments BEFORE INSERT OR UPDATE OR DELETE ON payroll_payments FOR EACH ROW EXECUTE FUNCTION app.period_guard('paid_on');

CREATE OR REPLACE FUNCTION app.payroll_run_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM payroll_payments WHERE run_id = OLD.id) THEN
      RAISE EXCEPTION 'Paie déjà payée : supprimez d''abord ses paiements' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM payroll_payments WHERE run_id = OLD.id) THEN
    IF (NEW.legal_entity_id, NEW.currency) IS DISTINCT FROM (OLD.legal_entity_id, OLD.currency) THEN
      RAISE EXCEPTION 'Paie déjà payée : entité et devise non modifiables' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.amount < (SELECT sum(amount) FROM payroll_payments WHERE run_id = OLD.id) THEN
      RAISE EXCEPTION 'Montant inférieur au total déjà payé' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_payroll_run_guard BEFORE UPDATE OR DELETE ON payroll_runs FOR EACH ROW EXECUTE FUNCTION app.payroll_run_guard();

SELECT app.install_standard_triggers('payroll_runs');
SELECT app.install_standard_triggers('payroll_payments');

ALTER TABLE payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_payments ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON payroll_runs, payroll_payments TO app_authenticated;
CREATE POLICY payroll_runs_all ON payroll_runs FOR ALL TO app_authenticated
  USING (app.entity_ok(tenant_id, legal_entity_id) AND app.hr_admin())
  WITH CHECK (app.entity_ok(tenant_id, legal_entity_id) AND app.has_role('admin', 'finance'));
CREATE POLICY payroll_payments_all ON payroll_payments FOR ALL TO app_authenticated
  USING (app.entity_ok(tenant_id, legal_entity_id) AND app.hr_admin())
  WITH CHECK (app.entity_ok(tenant_id, legal_entity_id) AND app.has_role('admin', 'finance'));

-- Retrait de toutes les réceptions d'une commande reçue : retour direct à « envoyée » (auparavant refusé)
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
        ('recue','recue_partielle'), ('recue_partielle','envoyee'), ('recue','envoyee')) THEN
      RAISE EXCEPTION 'Transition de commande interdite : % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status = 'demande' AND NEW.status = 'approuvee' AND NOT app.has_role('admin','direction') THEN
      RAISE EXCEPTION 'Approbation réservée à la direction' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status = 'approuvee' AND NEW.status = 'envoyee' AND NOT app.has_role('admin','direction','finance') THEN
      RAISE EXCEPTION 'Approbation réservée à la direction' USING ERRCODE = 'insufficient_privilege';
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


-- ---------------------------------------------------------------------------
-- Requalification d'une « facture fournisseur » saisie à tort pour la paie.
-- Crée le versement de paie (entité du projet, mois de la facture, montant TTC) ; reprend chaque paiement
-- (date, montant, banque, rapprochement) ; annule la facture (conservée pour la trace), annule la commande liée
-- si elle ne sert qu'à cette facture (réceptions retirées), archive l'organisation si elle n'est plus utilisée.
-- Admin ou finance seulement ; mois clôturés respectés (period_guard).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.invoice_to_payroll(inv uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE i invoices%ROWTYPE; e uuid; run uuid; a record; pp uuid; po purchase_orders%ROWTYPE;
BEGIN
  SELECT * INTO i FROM invoices WHERE id = inv FOR UPDATE;
  IF i.id IS NULL OR NOT app.fin_write(i.tenant_id, i.project_id) THEN
    RAISE EXCEPTION 'Accès refusé' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF i.direction <> 'fournisseur' OR i.kind <> 'facture' OR i.status = 'annulee' THEN
    RAISE EXCEPTION 'Seule une facture fournisseur non annulée peut être requalifiée en paie' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM invoices WHERE credited_invoice_id = i.id AND status <> 'annulee') THEN
    RAISE EXCEPTION 'Facture créditée par un avoir : requalification impossible' USING ERRCODE = 'check_violation';
  END IF;
  e := app.project_entity(i.project_id);
  IF NOT app.entity_ok(i.tenant_id, e) THEN RAISE EXCEPTION 'Accès refusé' USING ERRCODE = 'insufficient_privilege'; END IF;

  INSERT INTO payroll_runs (tenant_id, legal_entity_id, period, reference, label, currency, amount, due_date, notes)
  VALUES (i.tenant_id, e, date_trunc('month', i.issue_date)::date, i.number,
          (SELECT name FROM organizations WHERE id = i.org_id), i.currency, i.amount_ttc, i.due_date,
          concat_ws(E'\n', nullif(i.notes, ''), 'Requalifiée depuis la facture fournisseur ' || i.number || ' le ' || to_char(current_date, 'DD/MM/YYYY') || '.'))
  RETURNING id INTO run;

  FOR a IN SELECT pa.id AS alloc_id, pa.amount, p.* FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id WHERE pa.invoice_id = i.id LOOP
    IF EXISTS (SELECT 1 FROM payment_allocations WHERE payment_id = a.id AND invoice_id <> i.id) OR a.amount <> (SELECT amount FROM payments WHERE id = a.id) THEN
      RAISE EXCEPTION 'Paiement % partagé avec d''autres factures : corrigez-le d''abord', coalesce(a.reference, to_char(a.paid_on, 'DD/MM/YYYY')) USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO payroll_payments (tenant_id, run_id, legal_entity_id, paid_on, amount, method, reference, bank_account_id)
    VALUES (i.tenant_id, run, e, a.paid_on, a.amount, a.method, a.reference, a.bank_account_id) RETURNING id INTO pp;
    UPDATE bank_transactions SET payment_id = NULL, payroll_payment_id = pp WHERE payment_id = a.id;
    DELETE FROM payment_allocations WHERE id = a.alloc_id;
    DELETE FROM payments WHERE id = a.id;
  END LOOP;

  IF i.status = 'validee' THEN UPDATE invoices SET status = 'annulee' WHERE id = i.id;
  ELSE DELETE FROM invoices WHERE id = i.id; END IF;

  IF i.po_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invoices WHERE po_id = i.po_id AND id <> i.id AND status <> 'annulee') THEN
    SELECT * INTO po FROM purchase_orders WHERE id = i.po_id;
    IF po.status <> 'annulee' THEN
      DELETE FROM receipts WHERE po_line_id IN (SELECT id FROM po_lines WHERE po_id = po.id);
      IF (SELECT status FROM purchase_orders WHERE id = po.id) = 'demande' THEN
        DELETE FROM purchase_orders WHERE id = po.id;
      ELSE
        UPDATE purchase_orders SET status = 'annulee' WHERE id = po.id;
      END IF;
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM invoices WHERE org_id = i.org_id AND status <> 'annulee')
     AND NOT EXISTS (SELECT 1 FROM purchase_orders WHERE supplier_org_id = i.org_id AND status <> 'annulee')
     AND NOT EXISTS (SELECT 1 FROM payments WHERE org_id = i.org_id)
     AND NOT EXISTS (SELECT 1 FROM supplier_quotes WHERE supplier_org_id = i.org_id) THEN
    UPDATE organizations SET archived_at = now() WHERE id = i.org_id AND archived_at IS NULL;
  END IF;
  RETURN run;
END $$;
REVOKE ALL ON FUNCTION app.invoice_to_payroll(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_to_payroll(uuid) TO app_authenticated;
