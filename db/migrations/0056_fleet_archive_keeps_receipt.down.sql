-- Retour à la règle 0051 (archivage = place libérée)
DELETE FROM migration_issues WHERE migration = '0056_fleet_archive_keeps_receipt';
CREATE OR REPLACE FUNCTION app.equipment_po_line_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE rec numeric; n integer; r record;
BEGIN
  IF NEW.archived_at IS NOT NULL THEN RETURN NEW; END IF; -- archiver libère toujours une place
  IF NEW.po_line_id IS NULL THEN
    IF NEW.receipt_id IS NOT NULL THEN
      RAISE EXCEPTION 'Parc : réception sans ligne de commande' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.po_line_id IS NOT DISTINCT FROM OLD.po_line_id AND NEW.receipt_id IS NOT DISTINCT FROM OLD.receipt_id
     AND NOT (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL) THEN
    RETURN NEW;
  END IF;
  SELECT received_qty INTO rec FROM po_lines WHERE id = NEW.po_line_id AND tenant_id = NEW.tenant_id FOR UPDATE;
  SELECT count(*) INTO n FROM equipment WHERE po_line_id = NEW.po_line_id AND id <> NEW.id AND archived_at IS NULL;
  IF rec IS NULL OR n + 1 > floor(rec) THEN
    RAISE EXCEPTION 'Parc : plus d''équipements que d''unités reçues sur la ligne de commande' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.receipt_id IS NOT NULL THEN
    SELECT po_line_id, quantity INTO r FROM receipts WHERE id = NEW.receipt_id AND tenant_id = NEW.tenant_id FOR UPDATE;
    IF r.po_line_id IS DISTINCT FROM NEW.po_line_id THEN
      RAISE EXCEPTION 'Parc : la réception n''appartient pas à la ligne de commande' USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*) INTO n FROM equipment WHERE receipt_id = NEW.receipt_id AND id <> NEW.id AND archived_at IS NULL;
    IF n + 1 > floor(r.quantity) THEN
      RAISE EXCEPTION 'Parc : plus d''équipements que d''unités reçues sur la réception' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION app.receipt_fleet_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM equipment WHERE receipt_id = NEW.id AND archived_at IS NULL;
  IF n > floor(NEW.quantity) THEN
    RAISE EXCEPTION 'Réception : % équipement(s) au parc rattaché(s), quantité insuffisante', n USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
