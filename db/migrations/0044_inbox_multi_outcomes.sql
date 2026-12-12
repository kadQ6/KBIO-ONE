-- 2026-12-12 — K'Inbox : plusieurs traitements par élément (ex. facture + action, devis + rapport).
-- Un traitement par type au plus (pas de double facture par double clic). Les colonnes outcome/created_* d'inbox_items
-- restent celles du premier traitement (compatibilité) ; la liste complète est ici.
CREATE TABLE inbox_outcomes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inbox_item_id uuid NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('prospect','devis_fournisseur','facture','action_projet','rapport_technique','depense')),
  created_kind  text NOT NULL CHECK (created_kind IN ('opportunity','supplier_quote','invoice','action','activity','expense')),
  created_id    uuid NOT NULL,
  project_id    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid REFERENCES users(id) DEFAULT app.current_user_id(),
  UNIQUE (inbox_item_id, outcome),
  FOREIGN KEY (tenant_id, inbox_item_id) REFERENCES inbox_items(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX inbox_outcomes_tenant_idx ON inbox_outcomes (tenant_id, created_kind, created_id);

INSERT INTO inbox_outcomes (tenant_id, inbox_item_id, outcome, created_kind, created_id, project_id, created_at, created_by)
  SELECT tenant_id, id, outcome, created_kind, created_id, project_id, coalesce(processed_at, updated_at), processed_by
  FROM inbox_items WHERE created_id IS NOT NULL AND outcome IS NOT NULL;

ALTER TABLE inbox_outcomes ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON inbox_outcomes TO app_authenticated;
CREATE POLICY inbox_outcomes_select ON inbox_outcomes FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND EXISTS (SELECT 1 FROM inbox_items i WHERE i.id = inbox_item_id));
CREATE POLICY inbox_outcomes_insert ON inbox_outcomes FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND created_by = app.current_user_id()
    AND EXISTS (SELECT 1 FROM inbox_items i WHERE i.id = inbox_item_id AND i.owner_id = app.current_user_id()));
