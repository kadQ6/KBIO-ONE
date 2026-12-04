-- K'BIO ONE — Migration 0001 : fondations (identité, multi-tenant, audit, RLS)
-- Stratégie : le serveur se connecte avec le rôle propriétaire puis, pour toute
-- requête utilisateur, exécute SET LOCAL ROLE app_authenticated + contexte
-- (app.user_id, app.tenant_id) dans une transaction. La RLS s'applique alors.

CREATE EXTENSION IF NOT EXISTS citext;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_authenticated') THEN
    CREATE ROLE app_authenticated NOLOGIN;
  END IF;
END $$;
GRANT app_authenticated TO CURRENT_USER;

CREATE SCHEMA IF NOT EXISTS app;
GRANT USAGE ON SCHEMA app TO app_authenticated;
GRANT USAGE ON SCHEMA public TO app_authenticated;

-- ---------------------------------------------------------------------------
-- Contexte de requête
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
CREATE TYPE app.member_role AS ENUM ('admin', 'direction', 'chef_projet', 'technicien', 'finance', 'lecture');

-- ---------------------------------------------------------------------------
-- Triggers génériques
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.touch_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  NEW.created_at := OLD.created_at;
  NEW.created_by := OLD.created_by;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'tenant_id immuable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.set_created_by() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_by IS NULL THEN
    NEW.created_by := app.current_user_id();
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Identité
-- ---------------------------------------------------------------------------
CREATE TABLE tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{2,50}$'),
  base_currency char(3) NOT NULL DEFAULT 'EUR' CHECK (base_currency ~ '^[A-Z]{3}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  full_name     text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 200),
  password_hash text,
  locale        text NOT NULL DEFAULT 'fr' CHECK (locale IN ('fr', 'en')),
  is_active     boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        app.member_role NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships(user_id);

-- Fonctions d'autorisation (SECURITY DEFINER : lisent memberships sans récursion RLS)
CREATE OR REPLACE FUNCTION app.current_role() RETURNS app.member_role
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT m.role FROM memberships m
  WHERE m.user_id = app.current_user_id()
    AND m.tenant_id = app.current_tenant_id()
    AND m.is_active
$$;

CREATE OR REPLACE FUNCTION app.is_member() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.current_role() IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION app.has_role(VARIADIC roles app.member_role[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT coalesce(app.current_role() = ANY(roles), false)
$$;

-- Accès tenant : le tenant ciblé doit être le tenant actif ET l'utilisateur doit en être membre.
CREATE OR REPLACE FUNCTION app.tenant_ok(t uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT t = app.current_tenant_id() AND app.is_member()
$$;

CREATE TABLE legal_entities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  country     char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  registration_number text,
  tax_id      text,
  address     text,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

-- Restriction optionnelle d'un membre à certaines entités (vide = toutes)
CREATE TABLE membership_entities (
  tenant_id       uuid NOT NULL,
  membership_id   uuid NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  PRIMARY KEY (membership_id, legal_entity_id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id) ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION app.entity_ok(t uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT app.tenant_ok(t) AND (
    e IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM membership_entities me JOIN memberships m ON m.id = me.membership_id
      WHERE m.user_id = app.current_user_id() AND m.tenant_id = t
    )
    OR EXISTS (
      SELECT 1 FROM membership_entities me JOIN memberships m ON m.id = me.membership_id
      WHERE m.user_id = app.current_user_id() AND m.tenant_id = t AND me.legal_entity_id = e
    )
  )
$$;

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE SET NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  user_agent  text
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email       citext NOT NULL,
  role        app.member_role NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id)
);
CREATE INDEX invitations_tenant_idx ON invitations(tenant_id, created_at DESC);

CREATE TABLE login_attempts (
  id          bigserial PRIMARY KEY,
  email       citext NOT NULL,
  ip          text,
  success     boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_email_idx ON login_attempts(email, created_at DESC);

-- ---------------------------------------------------------------------------
-- Audit append-only
-- ---------------------------------------------------------------------------
CREATE TABLE audit_events (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,
  actor_id    uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  table_name  text NOT NULL,
  record_id   uuid,
  operation   text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE', 'ACTION')),
  changes     jsonb,
  source      text NOT NULL DEFAULT 'app'
);
CREATE INDEX audit_events_tenant_idx ON audit_events(tenant_id, occurred_at DESC);
CREATE INDEX audit_events_record_idx ON audit_events(record_id);

CREATE OR REPLACE FUNCTION app.forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events est en ajout seul' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER audit_events_immutable BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- Colonnes exclues de l'audit (secrets / bruit)
CREATE OR REPLACE FUNCTION app.audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE
  old_j jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
  new_j jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
  diff  jsonb;
  k     text;
  rec   jsonb := coalesce(new_j, old_j);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    diff := '{}'::jsonb;
    FOR k IN SELECT jsonb_object_keys(new_j) LOOP
      IF k NOT IN ('updated_at', 'version', 'password_hash', 'search')
         AND (old_j -> k) IS DISTINCT FROM (new_j -> k) THEN
        diff := diff || jsonb_build_object(k, jsonb_build_object('old', old_j -> k, 'new', new_j -> k));
      END IF;
    END LOOP;
    IF diff = '{}'::jsonb THEN RETURN NEW; END IF;
  ELSIF TG_OP = 'INSERT' THEN
    diff := new_j - 'password_hash' - 'search';
  ELSE
    diff := old_j - 'password_hash' - 'search';
  END IF;

  INSERT INTO audit_events (tenant_id, actor_id, table_name, record_id, operation, changes, source)
  VALUES (
    CASE WHEN rec ? 'tenant_id' THEN (rec ->> 'tenant_id')::uuid END,
    app.current_user_id(),
    TG_TABLE_NAME,
    (rec ->> 'id')::uuid,
    TG_OP,
    diff,
    coalesce(NULLIF(current_setting('app.source', true), ''), 'app')
  );
  RETURN coalesce(NEW, OLD);
END $$;

-- Helper : applique les triggers standards à une table métier
CREATE OR REPLACE FUNCTION app.install_standard_triggers(tbl regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON %s FOR EACH ROW EXECUTE FUNCTION app.set_created_by()', 'trg_created_by', tbl);
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION app.touch_row()', 'trg_touch', tbl);
  EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION app.audit_row()', 'trg_audit', tbl);
END $$;

SELECT app.install_standard_triggers('legal_entities');
SELECT app.install_standard_triggers('memberships');

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
-- sessions / login_attempts : aucune policy => inaccessibles au rôle applicatif.

GRANT SELECT, UPDATE ON tenants TO app_authenticated;
CREATE POLICY tenants_select ON tenants FOR SELECT TO app_authenticated USING (app.tenant_ok(id));
CREATE POLICY tenants_update ON tenants FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(id) AND app.has_role('admin')) WITH CHECK (app.tenant_ok(id));

-- Utilisateurs : visibles s'ils partagent le tenant actif ; modification de soi uniquement.
GRANT SELECT (id, email, full_name, locale, is_active, last_login_at, created_at) ON users TO app_authenticated;
GRANT UPDATE (full_name, locale) ON users TO app_authenticated;
CREATE POLICY users_select ON users FOR SELECT TO app_authenticated USING (
  id = app.current_user_id()
  OR (app.is_member() AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.tenant_id = app.current_tenant_id()))
);
CREATE POLICY users_update_self ON users FOR UPDATE TO app_authenticated
  USING (id = app.current_user_id()) WITH CHECK (id = app.current_user_id());

GRANT SELECT, INSERT, UPDATE ON memberships TO app_authenticated;
CREATE POLICY memberships_select ON memberships FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id));
CREATE POLICY memberships_write ON memberships FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.has_role('admin'));
CREATE POLICY memberships_update ON memberships FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.has_role('admin')) WITH CHECK (app.tenant_ok(tenant_id));

GRANT SELECT, INSERT, DELETE ON membership_entities TO app_authenticated;
CREATE POLICY me_select ON membership_entities FOR SELECT TO app_authenticated USING (app.tenant_ok(tenant_id));
CREATE POLICY me_insert ON membership_entities FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.has_role('admin'));
CREATE POLICY me_delete ON membership_entities FOR DELETE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.has_role('admin'));

GRANT SELECT, INSERT, UPDATE ON legal_entities TO app_authenticated;
CREATE POLICY le_select ON legal_entities FOR SELECT TO app_authenticated USING (app.entity_ok(tenant_id, id));
CREATE POLICY le_insert ON legal_entities FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.has_role('admin', 'direction'));
CREATE POLICY le_update ON legal_entities FOR UPDATE TO app_authenticated
  USING (app.entity_ok(tenant_id, id) AND app.has_role('admin', 'direction'))
  WITH CHECK (app.tenant_ok(tenant_id));

GRANT SELECT, INSERT, UPDATE ON invitations TO app_authenticated;
CREATE POLICY inv_all ON invitations FOR ALL TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.has_role('admin'))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.has_role('admin'));

GRANT SELECT ON audit_events TO app_authenticated;
CREATE POLICY audit_select ON audit_events FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.has_role('admin', 'direction'));

GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_authenticated;
