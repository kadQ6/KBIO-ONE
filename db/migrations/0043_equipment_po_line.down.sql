DROP TRIGGER IF EXISTS equipment_po_line_guard ON equipment;
DROP FUNCTION IF EXISTS app.equipment_po_line_guard();
DROP INDEX IF EXISTS equipment_po_line_idx;
ALTER TABLE equipment DROP CONSTRAINT IF EXISTS equipment_po_line_fk, DROP COLUMN IF EXISTS po_line_id;
