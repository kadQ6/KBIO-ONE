-- GMAO lot 3 — documentation technique par modèle (fabricant + modèle, partagée entre bases) ;
-- valeur d'acquisition des équipements (indicateur coût de maintenance / valeur du parc).

ALTER TABLE equipment ADD COLUMN acquisition_value numeric(18,2) CHECK (acquisition_value >= 0);

CREATE TABLE model_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  manufacturer text NOT NULL CHECK (length(btrim(manufacturer)) BETWEEN 1 AND 200),
  model        text CHECK (length(model) <= 200),
  model_key    text GENERATED ALWAYS AS (app.norm(btrim(manufacturer)) || '|' || app.norm(btrim(coalesce(model, '')))) STORED,
  doc_type     text NOT NULL CHECK (doc_type IN ('notice_utilisation','manuel_service','fiche_technique','protocole_maintenance','certificat','schema','autre')),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  revision     text CHECK (length(revision) <= 30),
  language     text CHECK (length(language) <= 10),
  issued_on    date,
  document_id  uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, model_key, document_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
CREATE INDEX model_documents_key_idx ON model_documents(tenant_id, model_key);
-- Clé de correspondance côté équipement (même normalisation) ; modèle vide = document valable pour tous les modèles du fabricant
CREATE OR REPLACE FUNCTION app.model_key(manufacturer text, model text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT app.norm(btrim(coalesce(manufacturer, ''))) || '|' || app.norm(btrim(coalesce(model, ''))) $$;

SELECT app.install_standard_triggers('model_documents'::regclass);
ALTER TABLE model_documents ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON model_documents TO app_authenticated;
CREATE POLICY model_documents_select ON model_documents FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.bio_read());
CREATE POLICY model_documents_insert ON model_documents FOR INSERT TO app_authenticated WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write());
CREATE POLICY model_documents_update ON model_documents FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.bio_write()) WITH CHECK (app.tenant_ok(tenant_id) AND app.bio_write());
CREATE POLICY model_documents_delete ON model_documents FOR DELETE TO app_authenticated USING (app.tenant_ok(tenant_id) AND app.bio_write());

-- Documents : lisibles aussi lorsqu'ils sont rattachés à un modèle
DROP POLICY documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    app.biz_read() OR created_by = app.current_user_id()
    OR EXISTS (SELECT 1 FROM intervention_reports r WHERE r.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_photos p WHERE p.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM equipment_documents d WHERE d.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM inbox_attachments a WHERE a.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM model_documents m WHERE m.document_id = documents.id)
  )
);
