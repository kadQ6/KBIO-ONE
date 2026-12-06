DROP FUNCTION IF EXISTS app.invoice_to_payroll(uuid);
ALTER TABLE bank_transactions DROP COLUMN IF EXISTS payroll_payment_id;
DROP TABLE IF EXISTS payroll_payments;
DROP TABLE IF EXISTS payroll_runs;
DROP FUNCTION IF EXISTS app.payroll_payment_guard();
DROP FUNCTION IF EXISTS app.payroll_run_guard();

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

