-- Audit 2026-12 (suite) — parc : l'archivage d'un équipement ne libère plus la quantité réceptionnée.
-- Une unité reçue entrée au parc reste consommée par son équipement, archivé ou non : l'archiver (rebut, perte, transfert)
-- ne permet pas de recréer une unité au parc depuis la même réception. La réactivation ne consomme pas de nouvelle place.
-- Les lignes et réceptions déjà au-delà de leur plafond (places libérées puis réoccupées) sont journalisées dans migration_issues.

CREATE OR REPLACE FUNCTION app.equipment_po_line_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE rec numeric; n integer; r record;
BEGIN
  IF NEW.po_line_id IS NULL THEN
    IF NEW.receipt_id IS NOT NULL THEN
      RAISE EXCEPTION 'Parc : réception sans ligne de commande' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- Archivage / réactivation : la place reste comptée, rien à recontrôler
  IF TG_OP = 'UPDATE' AND NEW.po_line_id IS NOT DISTINCT FROM OLD.po_line_id AND NEW.receipt_id IS NOT DISTINCT FROM OLD.receipt_id THEN
    RETURN NEW;
  END IF;
  SELECT received_qty INTO rec FROM po_lines WHERE id = NEW.po_line_id AND tenant_id = NEW.tenant_id FOR UPDATE;
  SELECT count(*) INTO n FROM equipment WHERE po_line_id = NEW.po_line_id AND id <> NEW.id;
  IF rec IS NULL OR n + 1 > floor(rec) THEN
    RAISE EXCEPTION 'Parc : plus d''équipements que d''unités reçues sur la ligne de commande (archivés compris)' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.receipt_id IS NOT NULL THEN
    SELECT po_line_id, quantity INTO r FROM receipts WHERE id = NEW.receipt_id AND tenant_id = NEW.tenant_id FOR UPDATE;
    IF r.po_line_id IS DISTINCT FROM NEW.po_line_id THEN
      RAISE EXCEPTION 'Parc : la réception n''appartient pas à la ligne de commande' USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*) INTO n FROM equipment WHERE receipt_id = NEW.receipt_id AND id <> NEW.id;
    IF n + 1 > floor(r.quantity) THEN
      RAISE EXCEPTION 'Parc : plus d''équipements que d''unités reçues sur la réception (archivés compris)' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Une réception ne peut descendre sous le nombre d'équipements qui lui sont rattachés, archivés compris
CREATE OR REPLACE FUNCTION app.receipt_fleet_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM equipment WHERE receipt_id = NEW.id;
  IF n > floor(NEW.quantity) THEN
    RAISE EXCEPTION 'Réception : % équipement(s) au parc rattaché(s) (archivés compris), quantité insuffisante', n USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Existant : dépassements créés par l'ancienne règle (archivage = place libérée), signalés sans rien modifier
INSERT INTO migration_issues (tenant_id, migration, object_table, object_id, detail)
SELECT l.tenant_id, '0056_fleet_archive_keeps_receipt', 'po_lines', l.id,
       'Ligne de commande : ' || count(e.id) || ' équipement(s) au parc (archivés compris) pour ' || floor(l.received_qty) || ' unité(s) reçue(s)'
  FROM po_lines l JOIN equipment e ON e.po_line_id = l.id
 GROUP BY l.tenant_id, l.id, l.received_qty HAVING count(e.id) > floor(l.received_qty);
INSERT INTO migration_issues (tenant_id, migration, object_table, object_id, detail)
SELECT r.tenant_id, '0056_fleet_archive_keeps_receipt', 'receipts', r.id,
       'Réception : ' || count(e.id) || ' équipement(s) au parc (archivés compris) pour ' || floor(r.quantity) || ' unité(s) reçue(s)'
  FROM receipts r JOIN equipment e ON e.receipt_id = r.id
 GROUP BY r.tenant_id, r.id, r.quantity HAVING count(e.id) > floor(r.quantity);
