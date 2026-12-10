-- Import de fichiers idempotent (audit 2026-12-10) : un même fichier confirmé deux fois (nouvel essai, deuxième onglet)
-- recréait toutes les lignes. Chaque import (fichier, type, projet cible) est enregistré : un second import du même
-- fichier exige une confirmation explicite ; un import en cours bloque le suivant.
CREATE TABLE data_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  document_id uuid NOT NULL,
  kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 80),
  project_id uuid,
  status text NOT NULL DEFAULT 'en_cours' CHECK (status IN ('en_cours', 'termine')),
  created_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
CREATE UNIQUE INDEX data_imports_target_key ON data_imports (tenant_id, document_id, kind, coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid));
SELECT app.install_standard_triggers('data_imports');
ALTER TABLE data_imports ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON data_imports TO app_authenticated;
CREATE POLICY data_imports_select ON data_imports FOR SELECT TO app_authenticated
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_member()));
CREATE POLICY data_imports_insert ON data_imports FOR INSERT TO app_authenticated
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_member()));
CREATE POLICY data_imports_update ON data_imports FOR UPDATE TO app_authenticated
  USING (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_member()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND (SELECT app.is_member()));
