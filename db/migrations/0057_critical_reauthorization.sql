-- Audit 2026-12 (suite) — réautorisation humaine après levée d'une réserve affectant un équipement critique.
-- Avant : sur un équipement « Autorisé », une réserve bloquante suspendait le verdict d'exploitation, et sa levée le
-- rétablissait automatiquement. Désormais, pour un équipement critique (criticité haute ou vitale, app.equipment_is_critical),
-- l'ouverture d'une réserve bloquante pose une suspension clinique (clinical_hold_*) que la levée NE retire PAS :
-- il faut une nouvelle décision « Autorisé » d'une personne habilitée, motivée (commentaire obligatoire), une fois
-- toutes les réserves bloquantes levées. Équipements non critiques : comportement inchangé (verdict rétabli à la levée).

CREATE OR REPLACE FUNCTION app.equipment_is_critical(c text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$ SELECT c IN ('haute', 'vitale') $$;

ALTER TABLE equipment ADD COLUMN clinical_hold_reservation_id uuid, ADD COLUMN clinical_hold_at timestamptz;
ALTER TABLE equipment ADD CONSTRAINT equipment_clinical_hold_fk FOREIGN KEY (tenant_id, clinical_hold_reservation_id)
  REFERENCES reservations(tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE equipment ADD CONSTRAINT equipment_clinical_hold_ck CHECK ((clinical_hold_reservation_id IS NULL) = (clinical_hold_at IS NULL));

-- La suspension clinique n'est ni posée ni retirée à la main
CREATE FUNCTION app.equipment_clinical_hold_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.clinical_hold_reservation_id IS NOT NULL
      OR TG_OP = 'UPDATE' AND (NEW.clinical_hold_reservation_id, NEW.clinical_hold_at) IS DISTINCT FROM (OLD.clinical_hold_reservation_id, OLD.clinical_hold_at))
     AND current_setting('app.lifecycle_write', true) IS DISTINCT FROM 'on'
     AND current_setting('app.clinical_hold', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Suspension clinique : posée par une réserve bloquante, levée uniquement par une réautorisation' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_equipment_clinical_hold_lock BEFORE INSERT OR UPDATE OF clinical_hold_reservation_id, clinical_hold_at ON equipment
  FOR EACH ROW EXECUTE FUNCTION app.equipment_clinical_hold_lock();

-- Réserve bloquante ouverte (création, passage en bloquante, réouverture, rattachement) sur un équipement critique autorisé ⇒ suspension
CREATE FUNCTION app.reservation_clinical_hold() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NEW.equipment_id IS NULL OR NOT NEW.is_blocking OR NEW.status = 'levee' THEN RETURN NEW; END IF;
  PERFORM set_config('app.clinical_hold', 'on', true);
  UPDATE equipment e SET clinical_hold_reservation_id = NEW.id, clinical_hold_at = now()
   WHERE e.id = NEW.equipment_id AND e.tenant_id = NEW.tenant_id AND e.lifecycle_stage = 'autorise'
     AND app.equipment_is_critical(e.criticality) AND e.clinical_hold_reservation_id IS NULL;
  PERFORM set_config('app.clinical_hold', 'off', true);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.reservation_clinical_hold() FROM PUBLIC;
CREATE TRIGGER trg_reservation_clinical_hold AFTER INSERT OR UPDATE OF is_blocking, status, equipment_id ON reservations
  FOR EACH ROW EXECUTE FUNCTION app.reservation_clinical_hold();

CREATE OR REPLACE FUNCTION app.lifecycle_event_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE
  e record; itv record; need text;
BEGIN
  IF app.current_user_id() IS NULL THEN
    RAISE EXCEPTION 'Cycle de vie : décision humaine requise' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO e FROM equipment WHERE id = NEW.equipment_id AND tenant_id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND OR NOT app.tenant_ok(NEW.tenant_id) OR NOT app.bio_write()
     OR (e.project_id IS NOT NULL AND NOT app.project_write_ok(NEW.tenant_id, e.project_id)) THEN
    RAISE EXCEPTION 'Cycle de vie : droits insuffisants' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF e.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cycle de vie : équipement archivé' USING ERRCODE = 'check_violation';
  END IF;
  NEW.from_stage := e.lifecycle_stage;
  NEW.decided_by := app.current_user_id();
  NEW.created_at := now();
  -- 0057 : « Autorisé » → « Autorisé » = réautorisation, possible uniquement sous suspension clinique (réserve levée sur équipement critique)
  IF NOT (app.lifecycle_next_ok(e.lifecycle_stage, NEW.stage)
          OR (e.lifecycle_stage = 'autorise' AND NEW.stage = 'autorise' AND e.clinical_hold_reservation_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'Cycle de vie : étape non autorisée depuis l''état courant' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.occurred_on > current_date THEN
    RAISE EXCEPTION 'Cycle de vie : date future' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.stage = 'affecte' AND e.site_id IS NULL THEN
    RAISE EXCEPTION 'Cycle de vie : site d''affectation requis' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.stage IN ('prerequis_valides','en_maintenance') AND length(trim(coalesce(NEW.note, ''))) = 0 THEN
    RAISE EXCEPTION 'Cycle de vie : commentaire requis' USING ERRCODE = 'check_violation';
  END IF;

  need := CASE NEW.stage WHEN 'installe' THEN 'installation' WHEN 'mis_en_service' THEN 'mes' WHEN 'forme' THEN 'formation' END;
  IF need IS NOT NULL THEN
    SELECT i.* INTO itv FROM interventions i JOIN intervention_equipment ie ON ie.intervention_id = i.id AND ie.equipment_id = e.id
      WHERE i.id = NEW.evidence_intervention_id AND i.tenant_id = NEW.tenant_id;
    IF NOT FOUND OR itv.status <> 'validee' OR NOT (need = ANY(itv.types)) OR itv.result = 'non_conforme' THEN
      RAISE EXCEPTION 'Cycle de vie : intervention validée requise (%)', need USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    NEW.evidence_intervention_id := NULL;
  END IF;

  IF NEW.stage = 'autorise' THEN
    IF NOT app.lifecycle_habilitated(NEW.tenant_id, e.id) THEN
      RAISE EXCEPTION 'Autorisation réservée aux personnes habilitées' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF EXISTS (SELECT 1 FROM reservations r WHERE r.equipment_id = e.id AND r.is_blocking AND r.status <> 'levee') THEN
      RAISE EXCEPTION 'Autorisation impossible : réserve bloquante ouverte' USING ERRCODE = 'check_violation';
    END IF;
    -- 0057 : réautorisation après suspension clinique = arbitrage humain motivé
    IF e.clinical_hold_reservation_id IS NOT NULL AND length(trim(coalesce(NEW.note, ''))) = 0 THEN
      RAISE EXCEPTION 'Réautorisation : décision motivée requise (réserve levée sur équipement critique)' USING ERRCODE = 'check_violation';
    END IF;
    -- 0045 : l'autorisation clinique exige un équipement techniquement disponible (pas de panne ni d'atelier en cours)
    IF e.status IN ('en_panne','hors_service','reforme')
       OR EXISTS (SELECT 1 FROM work_orders w WHERE w.equipment_id = e.id AND w.equipment_down AND w.status IN ('demande','planifie','en_cours'))
       OR EXISTS (SELECT 1 FROM workshop_jobs j WHERE j.equipment_id = e.id AND j.status <> 'sorti') THEN
      RAISE EXCEPTION 'Autorisation impossible : équipement techniquement indisponible' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  PERFORM set_config('app.lifecycle_write', 'on', true);
  UPDATE equipment SET lifecycle_stage = NEW.stage,
    -- 0045 : l'état technique n'est plus écrasé (une panne ou un hors service venant de la GMAO reste visible)
    status = CASE WHEN NEW.stage = 'en_maintenance' AND status = 'en_service' THEN 'en_maintenance'
                  WHEN NEW.stage = 'autorise' AND status IN ('en_maintenance','en_stock') THEN 'en_service' ELSE status END,
    commissioned_on = CASE WHEN NEW.stage = 'mis_en_service' THEN coalesce(commissioned_on, NEW.occurred_on) ELSE commissioned_on END,
    -- 0057 : seule une autorisation humaine lève la suspension clinique
    clinical_hold_reservation_id = CASE WHEN NEW.stage = 'autorise' THEN NULL ELSE clinical_hold_reservation_id END,
    clinical_hold_at = CASE WHEN NEW.stage = 'autorise' THEN NULL ELSE clinical_hold_at END
  WHERE id = e.id;
  PERFORM set_config('app.lifecycle_write', 'off', true);
  RETURN NEW;
END $$;

-- Reprise : équipements critiques autorisés ayant aujourd'hui une réserve bloquante ouverte ⇒ suspendus
SELECT set_config('app.clinical_hold', 'on', false);
UPDATE equipment e SET clinical_hold_reservation_id = r.id, clinical_hold_at = now()
  FROM (SELECT DISTINCT ON (equipment_id) id, equipment_id FROM reservations
         WHERE equipment_id IS NOT NULL AND is_blocking AND status <> 'levee' ORDER BY equipment_id, created_at, id) r
 WHERE r.equipment_id = e.id AND e.lifecycle_stage = 'autorise' AND app.equipment_is_critical(e.criticality);
SELECT set_config('app.clinical_hold', 'off', false);
