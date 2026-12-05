DROP POLICY IF EXISTS documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND (app.biz_read() OR created_by = app.current_user_id()));
DROP TRIGGER IF EXISTS trg_reservation_links ON reservations;
DROP INDEX IF EXISTS reservations_equipment_idx;
ALTER TABLE reservations DROP COLUMN IF EXISTS intervention_id, DROP COLUMN IF EXISTS equipment_id;
DROP TABLE IF EXISTS stock_movements, intervention_reports, intervention_photos, signatures, training_attendees, measurements,
  intervention_equipment, interventions, parts, maintenance_plans, equipment_documents, project_equipment, equipment CASCADE;
DROP FUNCTION IF EXISTS app.bio_read, app.bio_write, app.equipment_code, app.intervention_project, app.intervention_status,
  app.blocking_reservations, app.intervention_guard, app.intervention_plans, app.intervention_child_guard,
  app.intervention_equipment_link, app.reservation_links, app.signature_immutable, app.stock_guard CASCADE;
DROP SEQUENCE IF EXISTS app.equipment_code_seq, app.intervention_code_seq;
