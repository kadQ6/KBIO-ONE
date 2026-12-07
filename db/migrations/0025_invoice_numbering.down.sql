DROP INDEX IF EXISTS invoices_legal_number_uniq;
ALTER TABLE invoices DROP COLUMN IF EXISTS legal_seq, DROP COLUMN IF EXISTS draft_number;
DROP TABLE IF EXISTS invoice_sequences;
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
