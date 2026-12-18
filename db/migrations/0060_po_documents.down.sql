DROP POLICY documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    (app.biz_read() AND (category <> 'releve_bancaire' OR app.has_role('admin', 'direction', 'finance')))
    OR created_by = app.current_user_id()
    OR EXISTS (SELECT 1 FROM intervention_reports r WHERE r.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_photos p WHERE p.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_documents i WHERE i.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM equipment_documents d WHERE d.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM inbox_attachments a WHERE a.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM model_documents m WHERE m.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM expenses x WHERE x.document_id = documents.id)
  )
);
ALTER TABLE payments DROP COLUMN document_id;
ALTER TABLE purchase_orders DROP COLUMN supplier_ref, DROP COLUMN package_count, DROP COLUMN gross_weight_kg,
  DROP COLUMN chargeable_weight_kg, DROP COLUMN volume_m3, DROP COLUMN packing_list;
DROP TABLE po_documents;
DROP FUNCTION app.po_document_guard();
