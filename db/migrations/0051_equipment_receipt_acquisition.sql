-- Audit 2026-12 — parc :
-- (6) chaque équipement issu d'un achat est rattaché à SA réception effective (date réelle, plafond par réception) ;
-- (7) un équipement archivé n'est jamais recréé à l'identique (même fabricant + modèle + n° de série) : il se réactive ;
-- (8) la valeur d'acquisition porte sa devise et sa base de coût (commande HT, coût complet, saisie manuelle).

-- (6) Réception effective
ALTER TABLE equipment ADD COLUMN receipt_id uuid;
ALTER TABLE equipment ADD CONSTRAINT equipment_receipt_fk FOREIGN KEY (tenant_id, receipt_id) REFERENCES receipts(tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX equipment_receipt_idx ON equipment (receipt_id) WHERE receipt_id IS NOT NULL;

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
DROP TRIGGER IF EXISTS equipment_po_line_guard ON equipment;
CREATE TRIGGER equipment_po_line_guard BEFORE INSERT OR UPDATE OF po_line_id, receipt_id, archived_at ON equipment
  FOR EACH ROW EXECUTE FUNCTION app.equipment_po_line_guard();

-- Une réception ne peut descendre sous le nombre d'équipements qui lui sont rattachés (suppression : FK RESTRICT)
CREATE FUNCTION app.receipt_fleet_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM equipment WHERE receipt_id = NEW.id AND archived_at IS NULL;
  IF n > floor(NEW.quantity) THEN
    RAISE EXCEPTION 'Réception : % équipement(s) au parc rattaché(s), quantité insuffisante', n USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.receipt_fleet_guard() FROM PUBLIC;
CREATE TRIGGER receipts_fleet_guard BEFORE UPDATE OF quantity ON receipts FOR EACH ROW EXECUTE FUNCTION app.receipt_fleet_guard();

-- Reprise de l'existant : équipements issus d'une commande répartis sur les réceptions dans l'ordre chronologique,
-- dans la limite de chaque réception ; le surplus éventuel reste sans réception (signalé à l'écran).
DO $$
DECLARE e record; rc record; used integer;
BEGIN
  FOR e IN SELECT id, tenant_id, po_line_id FROM equipment WHERE po_line_id IS NOT NULL AND receipt_id IS NULL AND archived_at IS NULL ORDER BY created_at, id LOOP
    FOR rc IN SELECT id, quantity FROM receipts WHERE po_line_id = e.po_line_id AND tenant_id = e.tenant_id ORDER BY received_on, created_at, id LOOP
      SELECT count(*) INTO used FROM equipment WHERE receipt_id = rc.id AND archived_at IS NULL;
      IF used < floor(rc.quantity) THEN
        -- Historique du cycle de vie non réécrit (immuable) : seule l'origine est précisée
        UPDATE equipment SET receipt_id = rc.id WHERE id = e.id;
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- (7) Pas de recréation d'un équipement archivé
CREATE FUNCTION app.equipment_archived_duplicate_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE c text;
BEGIN
  IF NEW.archived_at IS NOT NULL OR NEW.serial_number IS NULL OR btrim(NEW.serial_number) = '' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.manufacturer, NEW.model, NEW.serial_number) IS NOT DISTINCT FROM (OLD.manufacturer, OLD.model, OLD.serial_number)
     AND OLD.archived_at IS NULL THEN RETURN NEW; END IF;
  SELECT code INTO c FROM equipment x
    WHERE x.tenant_id = NEW.tenant_id AND x.id <> NEW.id AND x.archived_at IS NOT NULL
      AND app.norm(x.serial_number) = app.norm(NEW.serial_number)
      AND app.norm(x.manufacturer) IS NOT DISTINCT FROM app.norm(NEW.manufacturer)
      AND app.norm(x.model) IS NOT DISTINCT FROM app.norm(NEW.model)
    LIMIT 1;
  IF c IS NOT NULL AND TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Équipement archivé existant (%) : réactivez-le au lieu de le recréer', c USING ERRCODE = 'unique_violation';
  END IF;
  IF c IS NOT NULL AND TG_OP = 'UPDATE' AND OLD.archived_at IS NULL THEN
    RAISE EXCEPTION 'Équipement archivé existant (%) : réactivez-le au lieu de le recréer', c USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.equipment_archived_duplicate_guard() FROM PUBLIC;
CREATE TRIGGER equipment_archived_duplicate_guard BEFORE INSERT OR UPDATE OF manufacturer, model, serial_number ON equipment
  FOR EACH ROW EXECUTE FUNCTION app.equipment_archived_duplicate_guard();

-- (8) Devise et base de la valeur d'acquisition
ALTER TABLE equipment
  ADD COLUMN acquisition_currency char(3) CHECK (acquisition_currency ~ '^[A-Z]{3}$'),
  ADD COLUMN acquisition_basis text CHECK (acquisition_basis IN ('commande_ht', 'cout_complet', 'manuel'));
-- Reprise : issus d'une commande = PU HT × taux figé de la commande, en devise du projet ; saisies = manuelles, devise du projet si connue
UPDATE equipment e SET acquisition_currency = p.currency, acquisition_basis = CASE WHEN e.po_line_id IS NOT NULL THEN 'commande_ht' ELSE 'manuel' END
  FROM projects p WHERE p.id = e.project_id AND e.acquisition_value IS NOT NULL;
UPDATE equipment SET acquisition_basis = 'manuel' WHERE acquisition_value IS NOT NULL AND acquisition_basis IS NULL;

CREATE FUNCTION app.equipment_acquisition_defaults() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF NEW.acquisition_value IS NULL THEN
    NEW.acquisition_currency := NULL; NEW.acquisition_basis := NULL;
    RETURN NEW;
  END IF;
  IF NEW.acquisition_value < 0 THEN RETURN NEW; END IF; -- refusée par la contrainte d'origine (message inchangé)
  IF NEW.acquisition_currency IS NULL AND NEW.project_id IS NOT NULL THEN
    SELECT currency INTO NEW.acquisition_currency FROM projects WHERE id = NEW.project_id AND tenant_id = NEW.tenant_id;
  END IF;
  NEW.acquisition_basis := coalesce(NEW.acquisition_basis, 'manuel');
  -- Données historiques sans projet ni devise : tolérées tant que la valeur n'est pas ressaisie (signalées à l'écran)
  IF NEW.acquisition_currency IS NULL AND (TG_OP = 'INSERT' OR NEW.acquisition_value IS DISTINCT FROM OLD.acquisition_value) THEN
    RAISE EXCEPTION 'Valeur d''acquisition : devise requise (équipement sans projet)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.equipment_acquisition_defaults() FROM PUBLIC;
CREATE TRIGGER equipment_acquisition_defaults BEFORE INSERT OR UPDATE OF acquisition_value, acquisition_currency, acquisition_basis, project_id ON equipment
  FOR EACH ROW EXECUTE FUNCTION app.equipment_acquisition_defaults();
