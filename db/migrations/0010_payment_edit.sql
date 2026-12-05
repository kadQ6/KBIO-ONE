-- Correction des paiements (date, montant, référence…) et suppression, sous contrôle :
-- paiement rapproché en banque : figé (annuler d'abord le rapprochement) ;
-- paiement affecté : tiers, sens, devise et entité figés, montant ≥ total affecté. Mois clôturé : déjà bloqué (period_guard).
CREATE OR REPLACE FUNCTION app.payment_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE allocated numeric;
BEGIN
  IF EXISTS (SELECT 1 FROM bank_transactions WHERE payment_id = OLD.id) AND (TG_OP = 'DELETE'
     OR (NEW.paid_on, NEW.amount, NEW.currency, NEW.direction, NEW.org_id, NEW.legal_entity_id, NEW.bank_account_id)
        IS DISTINCT FROM (OLD.paid_on, OLD.amount, OLD.currency, OLD.direction, OLD.org_id, OLD.legal_entity_id, OLD.bank_account_id)) THEN
    RAISE EXCEPTION 'Paiement rapproché en banque : annulez d''abord le rapprochement' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT coalesce(sum(amount), 0) INTO allocated FROM payment_allocations WHERE payment_id = OLD.id;
  IF allocated > 0 AND (NEW.currency, NEW.direction, NEW.org_id, NEW.legal_entity_id) IS DISTINCT FROM (OLD.currency, OLD.direction, OLD.org_id, OLD.legal_entity_id) THEN
    RAISE EXCEPTION 'Paiement affecté à des factures : tiers, sens, devise et entité non modifiables' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.amount < allocated THEN
    RAISE EXCEPTION 'Montant inférieur au total déjà affecté aux factures' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_payment_guard BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION app.payment_guard();
