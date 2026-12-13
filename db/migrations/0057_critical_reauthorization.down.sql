-- Retour au comportement 0045 (verdict rétabli à la levée de la réserve)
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
  IF NOT app.lifecycle_next_ok(e.lifecycle_stage, NEW.stage) THEN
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
    commissioned_on = CASE WHEN NEW.stage = 'mis_en_service' THEN coalesce(commissioned_on, NEW.occurred_on) ELSE commissioned_on END
  WHERE id = e.id;
  PERFORM set_config('app.lifecycle_write', 'off', true);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_reservation_clinical_hold ON reservations;
DROP FUNCTION IF EXISTS app.reservation_clinical_hold();
DROP TRIGGER IF EXISTS trg_equipment_clinical_hold_lock ON equipment;
DROP FUNCTION IF EXISTS app.equipment_clinical_hold_lock();
ALTER TABLE equipment DROP CONSTRAINT IF EXISTS equipment_clinical_hold_ck, DROP CONSTRAINT IF EXISTS equipment_clinical_hold_fk;
ALTER TABLE equipment DROP COLUMN IF EXISTS clinical_hold_at, DROP COLUMN IF EXISTS clinical_hold_reservation_id;
DROP FUNCTION IF EXISTS app.equipment_is_critical(text);
