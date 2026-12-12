-- Audit 2026-12 : une exigence éliminatoire déclarée « sans objet » doit être justifiée (réponse renseignée),
-- et l'envoi de l'offre exige une matrice complète (chaque besoin repris dans la matrice).
-- NOT VALID : les lignes existantes non justifiées restent lisibles (et signalées à l'écran et au garde-fou d'envoi),
-- mais toute création ou modification est contrôlée.
ALTER TABLE tender_compliance ADD CONSTRAINT tender_compliance_na_justified
  CHECK (NOT (eliminatory AND status = 'sans_objet') OR length(btrim(coalesce(response, ''))) > 0) NOT VALID;

CREATE OR REPLACE FUNCTION app.tender_send_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE n integer; na integer; missing integer;
BEGIN
  IF NEW.stage = 'offre_envoyee' AND OLD.stage IS DISTINCT FROM 'offre_envoyee' THEN
    SELECT count(*) FILTER (WHERE c.status IN ('a_verifier','partiel','non_conforme')),
           count(*) FILTER (WHERE c.status = 'sans_objet' AND length(btrim(coalesce(c.response, ''))) = 0)
      INTO n, na FROM public.tender_compliance c
      WHERE c.opportunity_id = NEW.id AND c.tenant_id = NEW.tenant_id AND c.eliminatory;
    IF n > 0 THEN
      RAISE EXCEPTION 'Envoi bloqué : % exigence(s) éliminatoire(s) non conforme(s) ou à vérifier', n USING ERRCODE = 'check_violation';
    END IF;
    IF na > 0 THEN
      RAISE EXCEPTION 'Envoi bloqué : % exigence(s) éliminatoire(s) « sans objet » sans justification', na USING ERRCODE = 'check_violation';
    END IF;
    -- Matrice incomplète : seulement si une matrice existe (opportunité hors AO : aucun effet)
    IF EXISTS (SELECT 1 FROM public.tender_compliance c WHERE c.opportunity_id = NEW.id AND c.tenant_id = NEW.tenant_id) THEN
      SELECT count(*) INTO missing FROM public.requirements r
        WHERE r.opportunity_id = NEW.id AND r.tenant_id = NEW.tenant_id
          AND NOT EXISTS (SELECT 1 FROM public.tender_compliance c WHERE c.requirement_id = r.id);
      IF missing > 0 THEN
        RAISE EXCEPTION 'Envoi bloqué : matrice de conformité incomplète (% besoin(s) non repris)', missing USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.tender_send_guard() FROM PUBLIC;
