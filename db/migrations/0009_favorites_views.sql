-- Favoris et vues enregistrées : personnels (un utilisateur, un espace), jamais partagés.
-- Un favori vers un enregistrement devenu inaccessible n'apparaît plus (jointure sous RLS côté lecture).
CREATE TABLE favorites (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE DEFAULT app.current_user_id(),
  kind       text NOT NULL CHECK (kind IN ('project','opportunity','equipment')),
  target_id  uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, kind, target_id)
);
CREATE INDEX favorites_target_idx ON favorites (kind, target_id);

CREATE TABLE saved_views (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE DEFAULT app.current_user_id(),
  list_key   text NOT NULL CHECK (list_key ~ '^[a-z0-9.-]{1,60}$'),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  query      text NOT NULL CHECK (length(query) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, list_key, name)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['favorites','saved_views'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_authenticated', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_authenticated USING (app.tenant_ok(tenant_id) AND user_id = app.current_user_id()) WITH CHECK (app.tenant_ok(tenant_id) AND user_id = app.current_user_id())', t || '_own', t);
  END LOOP;
END $$;
