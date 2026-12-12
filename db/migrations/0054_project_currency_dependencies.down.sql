-- Retour à la garde de 0048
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
