-- 2026-12-12 — Audit des calculs : intégrité financière garantie par la base.

-- 1. Devise d'un projet figée dès qu'une pièce financière y est rattachée (les taux enregistrés convertissent vers elle)
CREATE OR REPLACE FUNCTION app.project_currency_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NEW.currency IS DISTINCT FROM OLD.currency AND (
       EXISTS (SELECT 1 FROM invoices WHERE project_id = OLD.id)
    OR EXISTS (SELECT 1 FROM purchase_orders WHERE project_id = OLD.id)
    OR EXISTS (SELECT 1 FROM contracts WHERE project_id = OLD.id)
    OR EXISTS (SELECT 1 FROM expenses WHERE project_id = OLD.id)
    OR EXISTS (SELECT 1 FROM budgets WHERE project_id = OLD.id)) THEN
    RAISE EXCEPTION 'Devise du projet verrouillée : pièces financières existantes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_project_currency_guard BEFORE UPDATE OF currency ON projects FOR EACH ROW EXECUTE FUNCTION app.project_currency_guard();

-- 2. Avoir : rattaché à la commande de la facture d'origine ; cumul des avoirs validés plafonné à la facture (HT et TVA)
CREATE OR REPLACE FUNCTION app.credit_note_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE c invoices%ROWTYPE; ht numeric; tva numeric;
BEGIN
  IF NEW.credited_invoice_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO c FROM invoices WHERE id = NEW.credited_invoice_id FOR UPDATE;
  IF NEW.po_id IS NULL AND c.po_id IS NOT NULL THEN NEW.po_id := c.po_id; END IF;
  IF NEW.status = 'validee' THEN
    SELECT coalesce(sum(amount_ht), 0), coalesce(sum(tax_amount), 0) INTO ht, tva
      FROM invoices WHERE credited_invoice_id = NEW.credited_invoice_id AND status = 'validee' AND id <> NEW.id;
    IF ht + NEW.amount_ht > c.amount_ht OR tva + NEW.tax_amount > c.tax_amount THEN
      RAISE EXCEPTION 'Avoir supérieur au montant restant de la facture d''origine' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
-- Nom choisi pour s'exécuter avant trg_invoice_guard (ordre alphabétique) : la commande héritée est ensuite contrôlée
CREATE TRIGGER trg_credit_note_guard BEFORE INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION app.credit_note_guard();
-- Rattrapage des avoirs existants (ligne par ligne ; une période close refuse la mise à jour sans bloquer la migration)
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT a.id, c.po_id FROM invoices a JOIN invoices c ON c.id = a.credited_invoice_id WHERE a.po_id IS NULL AND c.po_id IS NOT NULL LOOP
    BEGIN UPDATE invoices SET po_id = r.po_id WHERE id = r.id; EXCEPTION WHEN others THEN NULL; END;
  END LOOP;
END $$;

-- 3. TVA récupérable : les avoirs fournisseurs validés viennent en déduction (montant négatif, suivi comme une facture)
CREATE OR REPLACE VIEW vat_items WITH (security_invoker = true) AS
  SELECT 'facture'::text AS source, i.id, i.tenant_id, i.project_id, i.number AS ref, o.name AS party, i.issue_date AS doc_date, i.currency,
         (CASE WHEN i.kind = 'avoir' THEN -i.tax_amount ELSE i.tax_amount END)::numeric(18,2) AS tax_amount,
         coalesce(v.status, 'a_recuperer') AS status, v.declared_period, v.recovered_on, v.notes, i.kind AS doc_kind
  FROM invoices i JOIN organizations o ON o.id = i.org_id LEFT JOIN vat_recoveries v ON v.invoice_id = i.id
  WHERE i.direction = 'fournisseur' AND i.status = 'validee' AND i.tax_amount > 0
  UNION ALL
  SELECT 'note'::text, e.id, e.tenant_id, e.project_id, e.label, coalesce(hp.full_name, u.full_name), e.spent_on, e.currency, e.tax_amount,
         coalesce(v.status, 'a_recuperer'), v.declared_period, v.recovered_on, v.notes, 'note'::text
  FROM expenses e LEFT JOIN hr_people hp ON hp.id = e.person_id LEFT JOIN users u ON u.id = e.employee_id
  LEFT JOIN vat_recoveries v ON v.expense_id = e.id
  WHERE e.status IN ('approuvee','remboursee') AND e.tax_amount > 0;

CREATE OR REPLACE FUNCTION app.vat_recovery_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE i invoices%ROWTYPE; x expenses%ROWTYPE; doc_date date;
BEGIN
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.invoice_id IS NOT NULL THEN
    SELECT * INTO i FROM invoices WHERE id = NEW.invoice_id;
    IF i.direction <> 'fournisseur' OR i.status <> 'validee' OR i.tax_amount <= 0 THEN
      RAISE EXCEPTION 'TVA récupérable : facture fournisseur validée avec TVA requise' USING ERRCODE = 'check_violation';
    END IF;
    doc_date := i.issue_date;
  ELSE
    SELECT * INTO x FROM expenses WHERE id = NEW.expense_id;
    IF x.status NOT IN ('approuvee','remboursee') OR x.tax_amount <= 0 THEN
      RAISE EXCEPTION 'TVA récupérable : note de frais approuvée avec TVA requise' USING ERRCODE = 'check_violation';
    END IF;
    doc_date := x.spent_on;
  END IF;
  IF NEW.recovered_on IS NOT NULL AND NEW.recovered_on < doc_date THEN
    RAISE EXCEPTION 'TVA récupérable : date de récupération antérieure à la facture' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('a_recuperer','non_recuperable') THEN NEW.recovered_on := NULL; END IF;
  IF NEW.status = 'a_recuperer' THEN NEW.declared_period := NULL; END IF;
  RETURN NEW;
END $$;
