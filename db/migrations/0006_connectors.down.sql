DROP POLICY IF EXISTS documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    app.biz_read() OR created_by = app.current_user_id()
    OR EXISTS (SELECT 1 FROM intervention_reports r WHERE r.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_photos p WHERE p.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM equipment_documents d WHERE d.document_id = documents.id)
  )
);
DROP TABLE IF EXISTS email_drafts, external_links, inbox_attachments, inbox_items, sync_jobs, connection_secrets, connections CASCADE;
DROP FUNCTION IF EXISTS app.draft_guard(), app.inbox_guard(), app.connection_owned(uuid);
DELETE FROM activities WHERE kind IN ('email','document');
ALTER TABLE activities DROP CONSTRAINT activities_kind_check;
ALTER TABLE activities ADD CONSTRAINT activities_kind_check
  CHECK (kind IN ('note','evenement','decision','reunion','visite','incident','livraison'));
