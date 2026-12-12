ALTER TABLE tender_compliance DROP CONSTRAINT IF EXISTS tender_compliance_na_justified;
CREATE OR REPLACE FUNCTION app.tender_send_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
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
