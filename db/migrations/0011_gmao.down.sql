DROP POLICY equipment_select ON equipment;
DROP POLICY equipment_insert ON equipment;
DROP POLICY equipment_update ON equipment;
CREATE POLICY equipment_select ON equipment FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.bio_read());
CREATE POLICY equipment_insert ON equipment FOR INSERT TO app_authenticated WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write());
CREATE POLICY equipment_update ON equipment FOR UPDATE TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.bio_write()) WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write());

DROP TRIGGER IF EXISTS trg_ie_base ON intervention_equipment;
DROP FUNCTION IF EXISTS app.intervention_equipment_base();
DROP TRIGGER IF EXISTS trg_equipment_base ON equipment;
DROP FUNCTION IF EXISTS app.equipment_base_guard();
DROP TABLE IF EXISTS maintenance_costs, gmao_budget_lines, gmao_settings, work_orders, equipment_transfers;
DROP FUNCTION IF EXISTS app.work_order_guard();
DROP SEQUENCE IF EXISTS app.work_order_code_seq;

CREATE TABLE project_equipment (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  equipment_id uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id) DEFAULT app.current_user_id(),
  PRIMARY KEY (project_id, equipment_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id) ON DELETE CASCADE
);
INSERT INTO project_equipment (tenant_id, project_id, equipment_id) SELECT tenant_id, project_id, id FROM equipment WHERE project_id IS NOT NULL;
ALTER TABLE project_equipment ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON project_equipment TO app_authenticated;
CREATE POLICY pe_select ON project_equipment FOR SELECT TO app_authenticated USING (app.project_ok(tenant_id, project_id));
CREATE POLICY pe_insert ON project_equipment FOR INSERT TO app_authenticated WITH CHECK (app.project_write_ok(tenant_id, project_id));
CREATE POLICY pe_delete ON project_equipment FOR DELETE TO app_authenticated USING (app.project_manage_ok(tenant_id, project_id));
CREATE OR REPLACE FUNCTION app.intervention_equipment_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_equipment (tenant_id, project_id, equipment_id)
  VALUES (NEW.tenant_id, app.intervention_project(NEW.intervention_id), NEW.equipment_id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ie_link AFTER INSERT ON intervention_equipment FOR EACH ROW EXECUTE FUNCTION app.intervention_equipment_link();
DROP INDEX IF EXISTS equipment_project_idx;
ALTER TABLE equipment DROP COLUMN project_id;
