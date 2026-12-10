-- Concurrence (audit 2026-12-10) : deux affectations (ou missions) simultanées de la même personne pouvaient passer chacune
-- le contrôle (total ≤ 100 %, pas de chevauchement) sans voir l'autre. La ligne de la personne est verrouillée d'abord :
-- les contrôles concurrents sont sérialisés.
CREATE OR REPLACE FUNCTION app.hr_allocation_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app'
AS $function$
DECLARE total numeric; p record;
BEGIN
  SELECT start_on, end_on, archived_at INTO p FROM hr_people WHERE id = NEW.person_id FOR NO KEY UPDATE;
  IF p.start_on IS NOT NULL AND NEW.month < date_trunc('month', p.start_on)::date
     OR p.end_on IS NOT NULL AND NEW.month > p.end_on THEN
    RAISE EXCEPTION 'Affectation hors de la période d''emploi' USING ERRCODE = 'check_violation', CONSTRAINT = 'hr_allocation_period';
  END IF;
  SELECT coalesce(sum(percent), 0) + NEW.percent INTO total FROM hr_allocations
    WHERE person_id = NEW.person_id AND month = NEW.month AND id <> NEW.id;
  IF total > 100 THEN
    RAISE EXCEPTION 'Affectation totale supérieure à 100 %% (% %%)', total USING ERRCODE = 'check_violation', CONSTRAINT = 'hr_allocation_total';
  END IF;
  RETURN NEW;
END $function$

;
CREATE OR REPLACE FUNCTION app.hr_mission_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app'
AS $function$
BEGIN
  PERFORM 1 FROM hr_people WHERE id = NEW.person_id FOR NO KEY UPDATE;
  IF NEW.status <> 'annulee' AND EXISTS (
    SELECT 1 FROM hr_missions m WHERE m.person_id = NEW.person_id AND m.id <> NEW.id AND m.status <> 'annulee'
      AND daterange(m.start_on, m.end_on, '[]') && daterange(NEW.start_on, NEW.end_on, '[]')) THEN
    RAISE EXCEPTION 'Mission en chevauchement pour cette personne' USING ERRCODE = 'check_violation', CONSTRAINT = 'hr_mission_overlap';
  END IF;
  RETURN NEW;
END $function$

;
