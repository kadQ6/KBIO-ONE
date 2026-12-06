DROP TRIGGER IF EXISTS trg_opp_proba ON opportunities;
DROP FUNCTION IF EXISTS app.opportunity_default_probability();
DROP FUNCTION IF EXISTS app.stage_default_probability(app.opportunity_stage);
DROP TABLE IF EXISTS vat_recoveries;
DROP FUNCTION IF EXISTS app.vat_recovery_guard();

-- Approbation des commandes : retour à admin/direction/finance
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
