-- Révocation automatique de l'autorisation d'exploitation clinique : dès qu'une réserve bloquante ouverte apparaît
-- (création, passage en bloquante, réouverture) sur une intervention autorisée ou l'un de ses équipements, l'autorisation
-- passe « suspendue » (horodatée, réserve en cause conservée). Ré-autorisation : décision humaine habilitée, une fois les
-- réserves bloquantes levées. La suspension n'est jamais posée ni retirée à la main.

ALTER TABLE interventions DROP CONSTRAINT interventions_authorization_status_check;
ALTER TABLE interventions ADD CONSTRAINT interventions_authorization_status_check
  CHECK (authorization_status IN ('non_demandee','autorisee','refusee','suspendue'));
ALTER TABLE interventions ADD COLUMN suspended_at timestamptz, ADD COLUMN suspended_reservation_id uuid,
  ADD FOREIGN KEY (tenant_id, suspended_reservation_id) REFERENCES reservations(tenant_id, id);

CREATE OR REPLACE FUNCTION app.intervention_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  frozen text[] := ARRAY['authorization_status','authorized_by','authorized_at','authorization_note','client_signatory','suspended_at','suspended_reservation_id','updated_at','version','search'];
  auto boolean := coalesce(current_setting('app.auto_suspend', true), '') = 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('brouillon','terminee') THEN
      RAISE EXCEPTION 'Transition d''intervention interdite' USING ERRCODE = 'check_violation';
    END IF;
    NEW.code := 'INT-' || to_char(NEW.started_on, 'YYYY') || '-' || lpad(nextval('app.intervention_code_seq')::text, 5, '0');
    NEW.validated_by := NULL; NEW.validated_at := NULL;
    NEW.authorization_status := 'non_demandee'; NEW.authorized_by := NULL; NEW.authorized_at := NULL;
    NEW.suspended_at := NULL; NEW.suspended_reservation_id := NULL;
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

  -- Suspension automatique (réserve bloquante apparue après l'autorisation) : posée uniquement par app.reservation_suspend
  IF auto AND OLD.authorization_status = 'autorisee' AND NEW.authorization_status = 'suspendue' THEN
    NEW.authorized_by := OLD.authorized_by; NEW.authorized_at := OLD.authorized_at; NEW.suspended_at := now();
    RETURN NEW;
  END IF;
  NEW.suspended_at := OLD.suspended_at; NEW.suspended_reservation_id := OLD.suspended_reservation_id;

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
      NEW.suspended_at := NULL; NEW.suspended_reservation_id := NULL;
    ELSIF NEW.authorization_status IN ('non_demandee', 'suspendue') THEN
      -- La suspension n'est jamais manuelle : elle résulte d'une réserve bloquante (refuser reste possible)
      RAISE EXCEPTION 'Transition d''intervention interdite' USING ERRCODE = 'check_violation';
    END IF;
    NEW.authorized_by := app.current_user_id(); NEW.authorized_at := now();
  ELSE
    NEW.authorized_by := OLD.authorized_by; NEW.authorized_at := OLD.authorized_at;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.reservation_suspend() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NOT NEW.is_blocking OR NEW.status = 'levee' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.is_blocking AND OLD.status <> 'levee'
     AND OLD.equipment_id IS NOT DISTINCT FROM NEW.equipment_id AND OLD.intervention_id IS NOT DISTINCT FROM NEW.intervention_id THEN
    RETURN NEW;
  END IF;
  PERFORM set_config('app.auto_suspend', 'on', true);
  UPDATE interventions i SET authorization_status = 'suspendue', suspended_reservation_id = NEW.id
   WHERE i.tenant_id = NEW.tenant_id AND i.authorization_status = 'autorisee'
     AND (i.id = NEW.intervention_id
       OR (NEW.equipment_id IS NOT NULL AND i.id IN (SELECT intervention_id FROM intervention_equipment WHERE equipment_id = NEW.equipment_id)));
  PERFORM set_config('app.auto_suspend', 'off', true);
  RETURN NEW;
END $$;
CREATE TRIGGER trg_reservation_suspend AFTER INSERT OR UPDATE ON reservations FOR EACH ROW EXECUTE FUNCTION app.reservation_suspend();

-- Reprise : autorisations déjà accordées alors qu'une réserve bloquante est ouverte ⇒ suspendues
SELECT set_config('app.auto_suspend', 'on', false);
UPDATE interventions i SET authorization_status = 'suspendue', suspended_reservation_id = (
    SELECT r.id FROM reservations r WHERE r.is_blocking AND r.status <> 'levee'
      AND (r.intervention_id = i.id OR r.equipment_id IN (SELECT equipment_id FROM intervention_equipment WHERE intervention_id = i.id))
    ORDER BY r.created_at LIMIT 1)
 WHERE i.authorization_status = 'autorisee' AND app.blocking_reservations(i.id) > 0;
SELECT set_config('app.auto_suspend', 'off', false);
