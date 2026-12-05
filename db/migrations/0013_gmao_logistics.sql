-- GMAO lot 2 — logistique par base :
-- stock par magasin (base = projet ; NULL = magasin central), transferts entre magasins, seuils par base, valorisation (coût moyen pondéré) ;
-- accessoires des équipements ; atelier (entrée → diagnostic → réparation / attente pièces → sortie).

-- ---------------------------------------------------------------------------
-- Stock par magasin
-- ---------------------------------------------------------------------------
-- Reprise : les mouvements existants restent au magasin central (le lien projet reste porté par l'intervention).
ALTER TABLE stock_movements DISABLE TRIGGER USER;
UPDATE stock_movements SET project_id = NULL WHERE project_id IS NOT NULL;
ALTER TABLE stock_movements ENABLE TRIGGER USER;

ALTER TABLE stock_movements
  ADD COLUMN unit_cost numeric(18,4) CHECK (unit_cost >= 0),
  ADD COLUMN transfer_id uuid,
  DROP CONSTRAINT stock_movements_check,
  ADD CONSTRAINT stock_movements_kind_sign CHECK ((kind = 'entree' AND quantity > 0) OR (kind = 'sortie' AND quantity < 0) OR kind IN ('ajustement','transfert')),
  ADD CONSTRAINT stock_movements_kind_check2 CHECK (kind IN ('entree','sortie','ajustement','transfert')),
  ADD CONSTRAINT stock_movements_transfer CHECK ((kind = 'transfert') = (transfer_id IS NOT NULL)),
  ADD CONSTRAINT stock_movements_cost CHECK (unit_cost IS NULL OR (kind = 'entree' AND project_id IS NOT NULL));
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_kind_check;
CREATE INDEX stock_movements_store_idx ON stock_movements(tenant_id, project_id, part_id);

-- Niveau d'un magasin jamais négatif ; consommation d'intervention : magasin de la base de l'intervention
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

-- Transfert : exactement deux mouvements opposés, magasins distincts (contrôlé en fin de transaction)
CREATE OR REPLACE FUNCTION app.stock_transfer_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE n int; s numeric; d int;
BEGIN
  SELECT count(*), sum(quantity), count(DISTINCT coalesce(project_id::text, '-')) INTO n, s, d FROM stock_movements WHERE transfer_id = NEW.transfer_id;
  IF n <> 2 OR s <> 0 OR d <> 2 THEN
    RAISE EXCEPTION 'Transfert de stock incohérent' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_stock_transfer AFTER INSERT ON stock_movements DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.transfer_id IS NOT NULL) EXECUTE FUNCTION app.stock_transfer_check();

-- Seuils et emplacement par base
CREATE TABLE stock_levels (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id   uuid NOT NULL,
  part_id      uuid NOT NULL,
  min_qty      numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  bin          text CHECK (length(bin) <= 100),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (project_id, part_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, part_id) REFERENCES parts(tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Accessoires des équipements
-- ---------------------------------------------------------------------------
CREATE TABLE equipment_accessories (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL,
  designation  text NOT NULL CHECK (length(designation) BETWEEN 1 AND 300),
  reference    text CHECK (length(reference) <= 100),
  serial_number text CHECK (length(serial_number) <= 100),
  quantity     integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 10000),
  status       text NOT NULL DEFAULT 'present' CHECK (status IN ('present','manquant','defectueux','remplace','retire')),
  consumable   boolean NOT NULL DEFAULT false,
  expires_on   date,
  notes        text CHECK (length(notes) <= 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX equipment_accessories_eq_idx ON equipment_accessories(equipment_id);

-- ---------------------------------------------------------------------------
-- Atelier
-- ---------------------------------------------------------------------------
CREATE SEQUENCE app.workshop_code_seq;
GRANT USAGE ON SEQUENCE app.workshop_code_seq TO app_authenticated;

CREATE TABLE workshop_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code         text NOT NULL DEFAULT '',
  project_id   uuid NOT NULL,
  equipment_id uuid NOT NULL,
  work_order_id uuid,
  intervention_id uuid,
  status       text NOT NULL DEFAULT 'entree' CHECK (status IN ('entree','diagnostic','en_reparation','attente_pieces','sorti')),
  received_on  date NOT NULL DEFAULT current_date,
  received_from text CHECK (length(received_from) <= 200),
  condition_in text CHECK (length(condition_in) <= 2000),
  accessories_in text CHECK (length(accessories_in) <= 1000),
  diagnosis    text CHECK (length(diagnosis) <= 5000),
  repair_done  text CHECK (length(repair_done) <= 5000),
  outcome      text CHECK (outcome IN ('repare','irreparable','sous_traite')),
  released_on  date,
  returned_to  text CHECK (length(returned_to) <= 200),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (status <> 'sorti' OR (outcome IS NOT NULL AND released_on IS NOT NULL)),
  CHECK ((status NOT IN ('en_reparation','attente_pieces') AND NOT (status = 'sorti' AND outcome = 'irreparable')) OR diagnosis IS NOT NULL),
  CHECK (released_on IS NULL OR released_on >= received_on),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES work_orders(tenant_id, id) ON DELETE SET NULL (work_order_id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE SET NULL (intervention_id)
);
CREATE UNIQUE INDEX workshop_open_equipment_idx ON workshop_jobs(equipment_id) WHERE status <> 'sorti';
CREATE INDEX workshop_jobs_project_idx ON workshop_jobs(tenant_id, project_id, status);

-- Transitions ; équipement de la base ; état de l'équipement (atelier → en maintenance ; sortie → selon l'issue)
CREATE OR REPLACE FUNCTION app.workshop_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.code IS NULL OR NEW.code = '' THEN
      NEW.code := 'AT-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('app.workshop_code_seq')::text, 5, '0');
    END IF;
    IF NEW.status <> 'entree' THEN RAISE EXCEPTION 'Un passage atelier commence à l''entrée' USING ERRCODE = 'check_violation'; END IF;
  ELSE
    IF NEW.project_id <> OLD.project_id OR NEW.equipment_id <> OLD.equipment_id OR NEW.code <> OLD.code THEN
      RAISE EXCEPTION 'Base, équipement et code non modifiables' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status = 'sorti' THEN RAISE EXCEPTION 'Passage atelier clos : non modifiable' USING ERRCODE = 'check_violation'; END IF;
    IF NEW.status <> OLD.status THEN
      ok := CASE OLD.status
        WHEN 'entree'         THEN NEW.status IN ('diagnostic','sorti')
        WHEN 'diagnostic'     THEN NEW.status IN ('en_reparation','attente_pieces','sorti')
        WHEN 'attente_pieces' THEN NEW.status IN ('en_reparation','sorti')
        WHEN 'en_reparation'  THEN NEW.status IN ('attente_pieces','sorti')
        ELSE false END;
      IF NOT ok THEN RAISE EXCEPTION 'Transition atelier non autorisée : % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation'; END IF;
    END IF;
  END IF;
  IF NEW.status = 'sorti' AND NEW.outcome = 'repare' AND length(trim(coalesce(NEW.repair_done, ''))) = 0 THEN
    RAISE EXCEPTION 'Réparation effectuée à décrire avant la sortie' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM equipment WHERE id = NEW.equipment_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'Équipement hors de la base GMAO du projet' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.work_order_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM work_orders WHERE id = NEW.work_order_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'Demande d''un autre projet' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.intervention_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM interventions WHERE id = NEW.intervention_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'Intervention d''un autre projet' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    UPDATE equipment SET status = 'en_maintenance' WHERE id = NEW.equipment_id AND status IN ('en_service','en_panne');
  ELSIF NEW.status = 'sorti' AND OLD.status <> 'sorti' THEN
    UPDATE equipment SET status = CASE NEW.outcome WHEN 'repare' THEN 'en_service' WHEN 'irreparable' THEN 'hors_service' ELSE status END
      WHERE id = NEW.equipment_id AND status IN ('en_maintenance','en_panne');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_workshop_guard BEFORE INSERT OR UPDATE ON workshop_jobs FOR EACH ROW EXECUTE FUNCTION app.workshop_guard();

-- ---------------------------------------------------------------------------
-- Triggers standards et RLS
-- ---------------------------------------------------------------------------
SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY['stock_levels','equipment_accessories','workshop_jobs']) AS t;

-- Mouvements : visibles / saisissables dans le périmètre du magasin (central : périmètre biomédical)
DROP POLICY stock_movements_select ON stock_movements;
DROP POLICY stock_movements_insert ON stock_movements;
CREATE POLICY stock_movements_select ON stock_movements FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.bio_read() AND (project_id IS NULL OR app.project_ok(tenant_id, project_id)));
CREATE POLICY stock_movements_insert ON stock_movements FOR INSERT TO app_authenticated WITH CHECK (
  app.tenant_ok(tenant_id) AND app.bio_write()
  AND (intervention_id IS NULL OR app.project_write_ok(tenant_id, app.intervention_project(intervention_id)))
  AND (project_id IS NULL OR app.project_write_ok(tenant_id, project_id)));

DO $$
DECLARE r record;
  eq_rd text := 'app.tenant_ok(tenant_id) AND app.bio_read() AND EXISTS (SELECT 1 FROM equipment e WHERE e.id = equipment_id)';
  eq_wr text := 'app.tenant_ok(tenant_id) AND app.bio_write() AND EXISTS (SELECT 1 FROM equipment e WHERE e.id = equipment_id AND (e.project_id IS NULL OR app.project_write_ok(e.tenant_id, e.project_id)))';
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('stock_levels', 'app.project_ok(tenant_id, project_id) AND app.bio_read()', 'app.project_write_ok(tenant_id, project_id) AND app.bio_write()', true),
    ('equipment_accessories', eq_rd, eq_wr, true),
    ('workshop_jobs', 'app.project_ok(tenant_id, project_id) AND app.bio_read()', 'app.project_write_ok(tenant_id, project_id) AND app.bio_write()', false)
  ) AS v(tbl, rd, wr, del) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE%s ON %I TO app_authenticated', CASE WHEN r.del THEN ', DELETE' ELSE '' END, r.tbl);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (%s)', r.tbl || '_select', r.tbl, r.rd);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (%s)', r.tbl || '_insert', r.tbl, r.wr);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (%s) WITH CHECK (%s)', r.tbl || '_update', r.tbl, r.wr, r.wr);
    IF r.del THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_authenticated USING (%s)', r.tbl || '_delete', r.tbl, r.wr);
    END IF;
  END LOOP;
END $$;
