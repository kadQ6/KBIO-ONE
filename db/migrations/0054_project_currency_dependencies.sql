-- Audit 2026-12 — Devise du projet : toutes les dépendances monétaires sont vérifiées avant changement (0048 ne voyait que
-- factures, commandes, contrats, dépenses et budgets). Ajout : coûts de maintenance, budget GMAO, taux horaires GMAO (base
-- et techniciens), coûts unitaires de stock, valeurs d'acquisition du parc exprimées dans la devise du projet.
-- Les opportunités portent leur propre devise : non concernées. Le message liste les dépendances trouvées.
CREATE OR REPLACE FUNCTION app.project_currency_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE deps text[] := '{}';
BEGIN
  IF NEW.currency IS NOT DISTINCT FROM OLD.currency THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM invoices WHERE project_id = OLD.id) THEN deps := array_append(deps, 'factures'); END IF;
  IF EXISTS (SELECT 1 FROM purchase_orders WHERE project_id = OLD.id) THEN deps := array_append(deps, 'commandes'); END IF;
  IF EXISTS (SELECT 1 FROM contracts WHERE project_id = OLD.id) THEN deps := array_append(deps, 'contrats'); END IF;
  IF EXISTS (SELECT 1 FROM expenses WHERE project_id = OLD.id) THEN deps := array_append(deps, 'dépenses'); END IF;
  IF EXISTS (SELECT 1 FROM budgets WHERE project_id = OLD.id) THEN deps := array_append(deps, 'budgets'); END IF;
  IF EXISTS (SELECT 1 FROM maintenance_costs WHERE project_id = OLD.id) THEN deps := array_append(deps, 'coûts de maintenance'); END IF;
  IF EXISTS (SELECT 1 FROM gmao_budget_lines WHERE project_id = OLD.id) THEN deps := array_append(deps, 'budget GMAO'); END IF;
  IF EXISTS (SELECT 1 FROM gmao_settings WHERE project_id = OLD.id AND hourly_rate IS NOT NULL)
     OR EXISTS (SELECT 1 FROM gmao_technicians WHERE project_id = OLD.id AND hourly_rate IS NOT NULL) THEN deps := array_append(deps, 'taux horaires GMAO'); END IF;
  IF EXISTS (SELECT 1 FROM stock_movements WHERE project_id = OLD.id AND unit_cost IS NOT NULL) THEN deps := array_append(deps, 'coûts de stock'); END IF;
  IF EXISTS (SELECT 1 FROM equipment WHERE project_id = OLD.id AND acquisition_value IS NOT NULL
             AND (acquisition_currency IS NULL OR acquisition_currency = OLD.currency)) THEN deps := array_append(deps, 'valeurs d''acquisition du parc'); END IF;
  IF cardinality(deps) > 0 THEN
    RAISE EXCEPTION 'Devise du projet verrouillée : pièces financières existantes (%)', array_to_string(deps, ', ') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
