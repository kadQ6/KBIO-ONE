-- Réservation de pièces pour une intervention planifiée, dans le magasin de sa base.
-- Disponible = niveau du magasin − réservations actives restantes. Une réservation ne peut dépasser le disponible ;
-- une sortie (consommation d'une autre intervention, transfert, ajustement) ne peut entamer les réservations des autres.
-- La consommation par l'intervention solde sa réservation ; validation / annulation de l'intervention ⇒ reliquat libéré.

CREATE TABLE part_reservations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id      uuid NOT NULL,
  intervention_id uuid NOT NULL,
  part_id         uuid NOT NULL,
  quantity        numeric(14,3) NOT NULL CHECK (quantity > 0),
  consumed        numeric(14,3) NOT NULL DEFAULT 0 CHECK (consumed >= 0),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','soldee','liberee')),
  needed_on       date,
  note            text CHECK (length(note) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  version         integer NOT NULL DEFAULT 1,
  CHECK (consumed <= quantity),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, part_id) REFERENCES parts(tenant_id, id)
);
CREATE INDEX part_reservations_store_idx ON part_reservations(project_id, part_id) WHERE status = 'active';
CREATE UNIQUE INDEX part_reservations_active_idx ON part_reservations(intervention_id, part_id) WHERE status = 'active';

-- Quantité réservée restante dans un magasin, hors une intervention donnée
CREATE OR REPLACE FUNCTION app.reserved_qty(p_part uuid, p_store uuid, p_except_itv uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT coalesce(sum(quantity - consumed), 0) FROM part_reservations
  WHERE part_id = p_part AND project_id = p_store AND status = 'active' AND intervention_id IS DISTINCT FROM p_except_itv
$$;

CREATE OR REPLACE FUNCTION app.part_reservation_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE lvl numeric; st text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.project_id := OLD.project_id; NEW.intervention_id := OLD.intervention_id; NEW.part_id := OLD.part_id;
    IF OLD.status <> 'active' AND (to_jsonb(NEW) - ARRAY['updated_at','version']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['updated_at','version']) THEN
      RAISE EXCEPTION 'Réservation close : non modifiable' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    NEW.project_id := app.intervention_project(NEW.intervention_id);
    NEW.consumed := 0; NEW.status := 'active';
  END IF;
  IF NEW.status = 'active' AND NEW.consumed >= NEW.quantity THEN NEW.status := 'soldee'; END IF;
  IF NEW.status <> 'active' THEN RETURN NEW; END IF;
  st := app.intervention_status(NEW.intervention_id);
  IF st NOT IN ('brouillon', 'terminee') THEN
    RAISE EXCEPTION 'Réservation impossible : intervention validée ou annulée' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM parts WHERE id = NEW.part_id FOR UPDATE;
  SELECT coalesce(sum(quantity), 0) INTO lvl FROM stock_movements WHERE part_id = NEW.part_id AND project_id = NEW.project_id;
  -- Le stock déjà consommé par cette intervention est sorti du niveau : seul le reliquat doit être disponible
  IF lvl - app.reserved_qty(NEW.part_id, NEW.project_id, NEW.intervention_id) < NEW.quantity - NEW.consumed THEN
    RAISE EXCEPTION 'Stock disponible insuffisant pour cette réservation' USING ERRCODE = 'check_violation', CONSTRAINT = 'part_reservation_available';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_part_reservation_guard BEFORE INSERT OR UPDATE ON part_reservations FOR EACH ROW EXECUTE FUNCTION app.part_reservation_guard();

-- Niveau du magasin : jamais négatif, et une sortie ne peut entamer les réservations des autres interventions
CREATE OR REPLACE FUNCTION app.stock_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE lvl numeric;
BEGIN
  IF NEW.intervention_id IS NOT NULL THEN NEW.project_id := app.intervention_project(NEW.intervention_id); END IF;
  PERFORM 1 FROM parts WHERE id = NEW.part_id FOR UPDATE;
  SELECT coalesce(sum(quantity), 0) INTO lvl FROM stock_movements WHERE part_id = NEW.part_id AND project_id IS NOT DISTINCT FROM NEW.project_id;
  IF lvl + NEW.quantity < 0 THEN
    RAISE EXCEPTION 'Stock insuffisant dans ce magasin' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.quantity < 0 AND NEW.project_id IS NOT NULL
     AND lvl + NEW.quantity < app.reserved_qty(NEW.part_id, NEW.project_id, NEW.intervention_id) THEN
    RAISE EXCEPTION 'Stock réservé pour une autre intervention' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Consommation par l'intervention : imputée sur sa réservation active
CREATE OR REPLACE FUNCTION app.stock_consume_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  UPDATE part_reservations SET consumed = least(quantity, consumed - NEW.quantity)
   WHERE intervention_id = NEW.intervention_id AND part_id = NEW.part_id AND status = 'active';
  RETURN NULL;
END $$;
CREATE TRIGGER trg_stock_consume_reservation AFTER INSERT ON stock_movements FOR EACH ROW
  WHEN (NEW.intervention_id IS NOT NULL AND NEW.quantity < 0) EXECUTE FUNCTION app.stock_consume_reservation();

-- Intervention validée ou annulée : reliquat libéré
CREATE OR REPLACE FUNCTION app.intervention_release_reservations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NEW.status IN ('validee', 'annulee') AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE part_reservations SET status = 'liberee' WHERE intervention_id = NEW.id AND status = 'active';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_intervention_release_reservations AFTER UPDATE OF status ON interventions FOR EACH ROW EXECUTE FUNCTION app.intervention_release_reservations();

SELECT app.install_standard_triggers('part_reservations'::regclass);
ALTER TABLE part_reservations ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON part_reservations TO app_authenticated;
CREATE POLICY part_reservations_select ON part_reservations FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.bio_read() AND app.project_ok(tenant_id, project_id));
CREATE POLICY part_reservations_insert ON part_reservations FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write() AND app.project_write_ok(tenant_id, app.intervention_project(intervention_id)));
CREATE POLICY part_reservations_update ON part_reservations FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.bio_write() AND app.project_write_ok(tenant_id, project_id))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write() AND app.project_write_ok(tenant_id, project_id));
