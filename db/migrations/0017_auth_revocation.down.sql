DROP TRIGGER IF EXISTS trg_reservation_suspend ON reservations;
DROP FUNCTION IF EXISTS app.reservation_suspend();
ALTER TABLE interventions DISABLE TRIGGER trg_intervention_guard;
UPDATE interventions SET authorization_status = 'refusee' WHERE authorization_status = 'suspendue';
ALTER TABLE interventions ENABLE TRIGGER trg_intervention_guard;

CREATE OR REPLACE FUNCTION app.intervention_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  frozen text[] := ARRAY['authorization_status','authorized_by','authorized_at','authorization_note','client_signatory','updated_at','version','search'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('brouillon','terminee') THEN
      RAISE EXCEPTION 'Transition d''intervention interdite' USING ERRCODE = 'check_violation';
    END IF;
    NEW.code := 'INT-' || to_char(NEW.started_on, 'YYYY') || '-' || lpad(nextval('app.intervention_code_seq')::text, 5, '0');
    NEW.validated_by := NULL; NEW.validated_at := NULL;
    NEW.authorization_status := 'non_demandee'; NEW.authorized_by := NULL; NEW.authorized_at := NULL;
    IF NEW.status = 'terminee' AND NEW.ended_on IS NULL THEN NEW.ended_on := NEW.started_on; END IF;
    RETURN NEW;
  END IF;

  NEW.code := OLD.code; NEW.client_uuid := OLD.client_uuid; NEW.project_id := OLD.project_id;
  IF OLD.status = 'annulee' THEN
    RAISE EXCEPTION 'Intervention validée : non modifiable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'validee' THEN
    IF (to_jsonb(NEW) - frozen) IS DISTINCT FROM (to_jsonb(OLD) - frozen) THEN
      RAISE EXCEPTION 'Intervention validée : non modifiable' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NEW.authorization_status IS DISTINCT FROM OLD.authorization_status THEN
      RAISE EXCEPTION 'Autorisation impossible : intervention non validée' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
      (OLD.status = 'brouillon' AND NEW.status IN ('terminee','annulee')) OR
      (OLD.status = 'terminee' AND NEW.status IN ('brouillon','validee','annulee'))) THEN
      RAISE EXCEPTION 'Transition d''intervention interdite' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'terminee' AND NEW.ended_on IS NULL THEN NEW.ended_on := NEW.started_on; END IF;
    NEW.validated_by := OLD.validated_by; NEW.validated_at := OLD.validated_at;
    IF NEW.status = 'validee' THEN
      -- Validation qualité : séparée du résultat technique, réservée aux personnes habilitées
      IF NOT app.project_manage_ok(NEW.tenant_id, NEW.project_id) THEN
        RAISE EXCEPTION 'Validation réservée aux personnes habilitées' USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.validated_by := app.current_user_id(); NEW.validated_at := now();
    END IF;
  END IF;

  -- Autorisation d'exploitation clinique : distincte de la validation, bloquée par toute réserve bloquante ouverte
  IF NEW.authorization_status IS DISTINCT FROM OLD.authorization_status THEN
    IF NOT app.project_manage_ok(NEW.tenant_id, NEW.project_id) THEN
      RAISE EXCEPTION 'Autorisation réservée aux personnes habilitées' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.authorization_status = 'autorisee' THEN
      IF NEW.result = 'non_conforme' THEN
        RAISE EXCEPTION 'Autorisation impossible : résultat non conforme' USING ERRCODE = 'check_violation';
      END IF;
      IF app.blocking_reservations(NEW.id) > 0 THEN
        RAISE EXCEPTION 'Autorisation impossible : réserve bloquante ouverte' USING ERRCODE = 'check_violation';
      END IF;
      IF length(trim(coalesce(NEW.client_signatory, ''))) = 0 THEN
        RAISE EXCEPTION 'Autorisation : signataire client requis' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NEW.authorization_status = 'non_demandee' THEN
      RAISE EXCEPTION 'Transition d''intervention interdite' USING ERRCODE = 'check_violation';
    END IF;
    NEW.authorized_by := app.current_user_id(); NEW.authorized_at := now();
  ELSE
    NEW.authorized_by := OLD.authorized_by; NEW.authorized_at := OLD.authorized_at;
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE interventions DROP COLUMN IF EXISTS suspended_reservation_id, DROP COLUMN IF EXISTS suspended_at;
ALTER TABLE interventions DROP CONSTRAINT interventions_authorization_status_check;
ALTER TABLE interventions ADD CONSTRAINT interventions_authorization_status_check CHECK (authorization_status IN ('non_demandee','autorisee','refusee'));
