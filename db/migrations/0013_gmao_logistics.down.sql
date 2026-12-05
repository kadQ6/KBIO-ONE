DROP TABLE IF EXISTS workshop_jobs, equipment_accessories, stock_levels;
DROP FUNCTION IF EXISTS app.workshop_guard();
DROP SEQUENCE IF EXISTS app.workshop_code_seq;
DROP TRIGGER IF EXISTS trg_stock_transfer ON stock_movements;
DROP FUNCTION IF EXISTS app.stock_transfer_check();
ALTER TABLE stock_movements DISABLE TRIGGER USER;
DELETE FROM stock_movements WHERE kind = 'transfert';
ALTER TABLE stock_movements ENABLE TRIGGER USER;
DROP INDEX IF EXISTS stock_movements_store_idx;
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_cost, DROP CONSTRAINT stock_movements_transfer,
  DROP CONSTRAINT stock_movements_kind_check2, DROP CONSTRAINT stock_movements_kind_sign,
  DROP COLUMN transfer_id, DROP COLUMN unit_cost,
  ADD CONSTRAINT stock_movements_kind_check CHECK (kind IN ('entree','sortie','ajustement')),
  ADD CONSTRAINT stock_movements_check CHECK ((kind = 'entree' AND quantity > 0) OR (kind = 'sortie' AND quantity < 0) OR kind = 'ajustement');

DROP POLICY stock_movements_select ON stock_movements;
DROP POLICY stock_movements_insert ON stock_movements;
CREATE POLICY stock_movements_select ON stock_movements FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.bio_read());
CREATE POLICY stock_movements_insert ON stock_movements FOR INSERT TO app_authenticated WITH CHECK (
  app.tenant_ok(tenant_id) AND app.bio_write()
  AND (intervention_id IS NULL OR app.project_write_ok(tenant_id, app.intervention_project(intervention_id))));

CREATE OR REPLACE FUNCTION app.stock_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE lvl numeric;
BEGIN
  PERFORM 1 FROM parts WHERE id = NEW.part_id FOR UPDATE;
  SELECT coalesce(sum(quantity), 0) INTO lvl FROM stock_movements WHERE part_id = NEW.part_id;
  IF lvl + NEW.quantity < 0 THEN
    RAISE EXCEPTION 'Stock insuffisant' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.intervention_id IS NOT NULL THEN NEW.project_id := app.intervention_project(NEW.intervention_id); END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.stock_guard() RESET search_path;
