-- Appels d'offres : pas d'envoi d'offre tant qu'une exigence éliminatoire de la matrice de conformité
-- est à vérifier, partielle ou non conforme. Opportunité sans matrice (hors AO) : aucun effet.
-- SECURITY DEFINER : le contrôle porte sur toute la matrice, quels que soient les droits de lecture de l'auteur.
CREATE FUNCTION app.tender_send_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE n integer;
BEGIN
  IF NEW.stage = 'offre_envoyee' AND OLD.stage IS DISTINCT FROM 'offre_envoyee' THEN
    SELECT count(*) INTO n FROM public.tender_compliance c
      WHERE c.opportunity_id = NEW.id AND c.tenant_id = NEW.tenant_id AND c.eliminatory
        AND c.status IN ('a_verifier','partiel','non_conforme');
    IF n > 0 THEN
      RAISE EXCEPTION 'Envoi bloqué : % exigence(s) éliminatoire(s) non conforme(s) ou à vérifier', n USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.tender_send_guard() FROM PUBLIC;
CREATE TRIGGER opportunities_tender_send_guard BEFORE UPDATE OF stage ON opportunities
  FOR EACH ROW EXECUTE FUNCTION app.tender_send_guard();
