ALTER TABLE equipment DROP CONSTRAINT IF EXISTS equipment_delivery_complete,
  DROP COLUMN IF EXISTS delivered_to, DROP COLUMN IF EXISTS delivered_on, DROP COLUMN IF EXISTS storage_location;
DROP TRIGGER IF EXISTS trg_payment_po_guard ON payments;
DROP FUNCTION IF EXISTS app.payment_po_guard();
DROP INDEX IF EXISTS payments_po_idx;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_po_fk, DROP COLUMN IF EXISTS po_id;
DROP INDEX IF EXISTS po_lines_location_idx;
DROP INDEX IF EXISTS po_lines_site_idx;
ALTER TABLE po_lines DROP CONSTRAINT IF EXISTS po_lines_location_fk, DROP CONSTRAINT IF EXISTS po_lines_site_fk,
  DROP COLUMN IF EXISTS location_id, DROP COLUMN IF EXISTS site_id;
ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS purchase_orders_arrival_dates, DROP CONSTRAINT IF EXISTS purchase_orders_shipping_dates,
  DROP COLUMN IF EXISTS arrived_on, DROP COLUMN IF EXISTS customs_status, DROP COLUMN IF EXISTS eta, DROP COLUMN IF EXISTS shipped_on,
  DROP COLUMN IF EXISTS tracking_ref, DROP COLUMN IF EXISTS forwarder, DROP COLUMN IF EXISTS shipping_mode;
