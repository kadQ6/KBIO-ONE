-- Documents PDF d'intervention (2026-12-14, demande utilisateur) : PV signés, fiches d'installation, de mise en service ou de
-- formation scannées, rattachés à l'intervention qu'ils attestent. Jusqu'ici, seule une photo (JPEG/PNG/WebP) pouvait y être
-- jointe. Table distincte de intervention_photos : le PV généré incorpore les photos comme images, un PDF n'y a pas sa place.
-- Mêmes règles que les photos : lecture par les membres du projet, écriture par ceux qui peuvent modifier le projet,
-- verrouillage une fois l'intervention validée ou annulée, audit, isolation par tenant.

CREATE TABLE intervention_documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL,
  document_id uuid NOT NULL,
  caption     text CHECK (caption IS NULL OR length(caption) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (intervention_id, document_id),
  FOREIGN KEY (tenant_id, intervention_id) REFERENCES interventions(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
CREATE INDEX intervention_documents_document_id_idx ON intervention_documents (document_id);

SELECT app.install_standard_triggers('intervention_documents'::regclass);
CREATE TRIGGER trg_child_guard BEFORE INSERT OR UPDATE OR DELETE ON intervention_documents
  FOR EACH ROW EXECUTE FUNCTION app.intervention_child_guard();

ALTER TABLE intervention_documents ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON intervention_documents TO app_authenticated;
CREATE POLICY intervention_documents_select ON intervention_documents FOR SELECT TO app_authenticated
  USING (app.project_ok(tenant_id, app.intervention_project(intervention_id)) AND app.bio_read());
CREATE POLICY intervention_documents_insert ON intervention_documents FOR INSERT TO app_authenticated
  WITH CHECK (app.project_write_ok(tenant_id, app.intervention_project(intervention_id)));
CREATE POLICY intervention_documents_update ON intervention_documents FOR UPDATE TO app_authenticated
  USING (app.project_write_ok(tenant_id, app.intervention_project(intervention_id)))
  WITH CHECK (app.project_write_ok(tenant_id, app.intervention_project(intervention_id)));
CREATE POLICY intervention_documents_delete ON intervention_documents FOR DELETE TO app_authenticated
  USING (app.project_write_ok(tenant_id, app.intervention_project(intervention_id)));

-- Le fichier est lisible par quiconque voit l'intervention (RLS de intervention_documents appliquée dans la sous-requête),
-- comme les photos. Le reste de la politique est inchangé (0035).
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
