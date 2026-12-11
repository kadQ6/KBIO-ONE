-- Cycle de vie équipement en 9 états, piloté par un journal d'étapes en ajout seul.
-- Commandé → Réceptionné → Affecté → Prérequis validés → Installé → Mis en service → Formation réalisée
-- → Autorisé à l'exploitation (décision humaine habilitée) ⇄ En maintenance (retour = nouvelle autorisation).
-- Les étapes techniques exigent une preuve réelle (intervention validée du bon type sur l'équipement).
ALTER TABLE equipment ADD COLUMN lifecycle_stage text CHECK (lifecycle_stage IN
  ('commande','receptionne','affecte','prerequis_valides','installe','mis_en_service','forme','autorise','en_maintenance'));

CREATE TABLE equipment_lifecycle_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL,
  from_stage  text,
  stage       text NOT NULL CHECK (stage IN ('commande','receptionne','affecte','prerequis_valides','installe','mis_en_service','forme','autorise','en_maintenance')),
  occurred_on date NOT NULL DEFAULT current_date,
  note        text CHECK (length(note) <= 2000),
  evidence_intervention_id uuid,
  decided_by  uuid NOT NULL REFERENCES users(id) DEFAULT app.current_user_id(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_intervention_id) REFERENCES interventions(tenant_id, id)
);
CREATE INDEX equipment_lifecycle_events_eq_idx ON equipment_lifecycle_events (equipment_id, created_at);
CREATE INDEX equipment_lifecycle_events_itv_idx ON equipment_lifecycle_events (evidence_intervention_id) WHERE evidence_intervention_id IS NOT NULL;

-- Habilitation à autoriser l'exploitation : direction / administration, ou gestionnaire du projet de rattachement.
CREATE OR REPLACE FUNCTION app.lifecycle_habilitated(t uuid, eq uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.tenant_ok(t) AND (app.has_role('admin','direction') OR EXISTS (
    SELECT 1 FROM equipment e WHERE e.id = eq AND e.tenant_id = t AND e.project_id IS NOT NULL AND app.project_manage_ok(t, e.project_id)))
$$;

CREATE OR REPLACE FUNCTION app.lifecycle_next_ok(f text, s text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE coalesce(f, '')
    WHEN '' THEN s IN ('commande','receptionne')
    WHEN 'commande' THEN s = 'receptionne'
    WHEN 'receptionne' THEN s = 'affecte'
    WHEN 'affecte' THEN s = 'prerequis_valides'
    WHEN 'prerequis_valides' THEN s = 'installe'
    WHEN 'installe' THEN s = 'mis_en_service'
    WHEN 'mis_en_service' THEN s = 'forme'
    WHEN 'forme' THEN s = 'autorise'
    WHEN 'autorise' THEN s = 'en_maintenance'
    WHEN 'en_maintenance' THEN s = 'autorise'
    ELSE false END
$$;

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
  END IF;

  PERFORM set_config('app.lifecycle_write', 'on', true);
  UPDATE equipment SET lifecycle_stage = NEW.stage,
    status = CASE NEW.stage WHEN 'en_maintenance' THEN 'en_maintenance' WHEN 'autorise' THEN 'en_service' ELSE status END,
    commissioned_on = CASE WHEN NEW.stage = 'mis_en_service' THEN coalesce(commissioned_on, NEW.occurred_on) ELSE commissioned_on END
  WHERE id = e.id;
  PERFORM set_config('app.lifecycle_write', 'off', true);
  RETURN NEW;
END $$;
CREATE TRIGGER trg_lifecycle_event_guard BEFORE INSERT ON equipment_lifecycle_events FOR EACH ROW EXECUTE FUNCTION app.lifecycle_event_guard();

-- L'état ne change que par le journal d'étapes.
CREATE OR REPLACE FUNCTION app.equipment_lifecycle_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.lifecycle_stage IS NOT NULL OR TG_OP = 'UPDATE' AND NEW.lifecycle_stage IS DISTINCT FROM OLD.lifecycle_stage)
     AND current_setting('app.lifecycle_write', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Cycle de vie : état modifiable uniquement par une étape enregistrée' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_equipment_lifecycle_lock BEFORE INSERT OR UPDATE OF lifecycle_stage ON equipment FOR EACH ROW EXECUTE FUNCTION app.equipment_lifecycle_lock();

ALTER TABLE equipment_lifecycle_events ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON equipment_lifecycle_events TO app_authenticated;
CREATE POLICY lifecycle_select ON equipment_lifecycle_events FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND EXISTS (SELECT 1 FROM equipment e WHERE e.id = equipment_id));
CREATE POLICY lifecycle_insert ON equipment_lifecycle_events FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write());
