-- Interconnexion achats → parc : un équipement créé depuis une ligne de commande réceptionnée garde son origine.
-- Au plus une unité au parc par unité reçue (contrôlé par l'action ; la base refuse au-delà de la quantité reçue).
ALTER TABLE equipment ADD COLUMN po_line_id uuid;
ALTER TABLE equipment ADD CONSTRAINT equipment_po_line_fk FOREIGN KEY (tenant_id, po_line_id) REFERENCES po_lines(tenant_id, id) ON DELETE SET NULL (po_line_id);
CREATE INDEX equipment_po_line_idx ON equipment (po_line_id) WHERE po_line_id IS NOT NULL;

CREATE FUNCTION app.equipment_po_line_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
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
REVOKE ALL ON FUNCTION app.equipment_po_line_guard() FROM PUBLIC;
CREATE TRIGGER equipment_po_line_guard BEFORE INSERT OR UPDATE OF po_line_id ON equipment FOR EACH ROW EXECUTE FUNCTION app.equipment_po_line_guard();
