DROP TRIGGER IF EXISTS equipment_acquisition_defaults ON equipment;
DROP FUNCTION IF EXISTS app.equipment_acquisition_defaults();
ALTER TABLE equipment DROP COLUMN IF EXISTS acquisition_basis, DROP COLUMN IF EXISTS acquisition_currency;
DROP TRIGGER IF EXISTS equipment_archived_duplicate_guard ON equipment;
DROP FUNCTION IF EXISTS app.equipment_archived_duplicate_guard();
DROP TRIGGER IF EXISTS receipts_fleet_guard ON receipts;
DROP FUNCTION IF EXISTS app.receipt_fleet_guard();
DROP TRIGGER IF EXISTS equipment_po_line_guard ON equipment;
CREATE OR REPLACE FUNCTION app.equipment_po_line_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE rec numeric; n integer;
BEGIN
  IF NEW.po_line_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.po_line_id IS NOT DISTINCT FROM OLD.po_line_id) THEN RETURN NEW; END IF;
  SELECT received_qty INTO rec FROM po_lines WHERE id = NEW.po_line_id AND tenant_id = NEW.tenant_id FOR UPDATE;
  SELECT count(*) INTO n FROM equipment WHERE po_line_id = NEW.po_line_id AND id <> NEW.id AND archived_at IS NULL;
  IF rec IS NULL OR n + 1 > floor(rec) THEN
    RAISE EXCEPTION 'Parc : plus d''équipements que d''unités reçues sur la ligne de commande' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER equipment_po_line_guard BEFORE INSERT OR UPDATE OF po_line_id ON equipment FOR EACH ROW EXECUTE FUNCTION app.equipment_po_line_guard();
DROP INDEX IF EXISTS equipment_receipt_idx;
ALTER TABLE equipment DROP CONSTRAINT IF EXISTS equipment_receipt_fk;
ALTER TABLE equipment DROP COLUMN IF EXISTS receipt_id;
