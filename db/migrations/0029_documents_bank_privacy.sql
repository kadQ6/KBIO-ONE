-- Audit 2026-12-10 : les relevés bancaires importés (virements de salaires, soldes) étaient lisibles par tout profil métier
-- (direction, chef de projet, lecture) connaissant l'identifiant du document. Ils sont désormais réservés aux profils
-- habilités à la banque (admin, direction, finance), comme les opérations bancaires elles-mêmes, et à leur auteur.
DROP POLICY documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    (app.biz_read() AND (category <> 'releve_bancaire' OR app.has_role('admin', 'direction', 'finance')))
    OR created_by = app.current_user_id()
    OR EXISTS (SELECT 1 FROM intervention_reports r WHERE r.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_photos p WHERE p.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM equipment_documents d WHERE d.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM inbox_attachments a WHERE a.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM model_documents m WHERE m.document_id = documents.id)
  )
);
