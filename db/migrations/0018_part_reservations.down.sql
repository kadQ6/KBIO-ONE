DROP TRIGGER IF EXISTS trg_intervention_release_reservations ON interventions;
DROP FUNCTION IF EXISTS app.intervention_release_reservations();
DROP TRIGGER IF EXISTS trg_stock_consume_reservation ON stock_movements;
DROP FUNCTION IF EXISTS app.stock_consume_reservation();
DROP TABLE IF EXISTS part_reservations;
DROP FUNCTION IF EXISTS app.part_reservation_guard();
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
  RETURN NEW;
END $$;

DROP FUNCTION IF EXISTS app.reserved_qty(uuid, uuid, uuid);
