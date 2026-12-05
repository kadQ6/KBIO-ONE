-- K'BIO ONE — Migration 0006 : connecteurs (messagerie IMAP/SMTP), K'Inbox, liens externes, brouillons d'email

-- Journal : entrées issues d'un email ou d'un document rattaché
ALTER TABLE activities DROP CONSTRAINT activities_kind_check;
ALTER TABLE activities ADD CONSTRAINT activities_kind_check
  CHECK (kind IN ('note','evenement','decision','reunion','visite','incident','livraison','email','document'));

-- ---------------------------------------------------------------------------
-- Connexions (une par utilisateur et fournisseur). Aucun secret ici.
-- ---------------------------------------------------------------------------
CREATE TABLE connections (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE DEFAULT app.current_user_id(),
  provider    text NOT NULL CHECK (provider IN ('mail')),
  config      jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'non_teste' CHECK (status IN ('non_teste','connecte','erreur','deconnecte')),
  last_success_at timestamptz,
  last_sync_at timestamptz,
  last_error  text CHECK (length(last_error) <= 2000),
  last_error_at timestamptz,
  imap_uidvalidity bigint,
  imap_last_uid bigint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id, provider),
  UNIQUE (tenant_id, id)
);

-- Secrets chiffrés (AES-256-GCM côté serveur) : aucune policy => inaccessibles au rôle applicatif.
CREATE TABLE connection_secrets (
  connection_id uuid PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
  secret_enc  text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sync_jobs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('test','fetch','send')),
  trigger     text NOT NULL DEFAULT 'manuel' CHECK (trigger IN ('manuel','planifie')),
  status      text NOT NULL DEFAULT 'en_cours' CHECK (status IN ('en_cours','reussi','echec')),
  attempts    integer NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 10),
  stats       jsonb NOT NULL DEFAULT '{}'::jsonb,
  error       text CHECK (length(error) <= 2000),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX sync_jobs_conn_idx ON sync_jobs (connection_id, started_at DESC);

CREATE OR REPLACE FUNCTION app.connection_owned(c uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT EXISTS (SELECT 1 FROM connections WHERE id = c AND user_id = app.current_user_id() AND app.tenant_ok(tenant_id))
$$;

-- ---------------------------------------------------------------------------
-- K'Inbox : capture → suggestion → validation → rattachement
-- ---------------------------------------------------------------------------
CREATE TABLE inbox_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_id    uuid NOT NULL REFERENCES users(id) DEFAULT app.current_user_id(),
  source      text NOT NULL CHECK (source IN ('email','fichier','texte')),
  connection_id uuid,
  external_id text CHECK (length(external_id) <= 1000),
  content_hash char(64) NOT NULL,
  subject     text CHECK (length(subject) <= 1000),
  sender      text CHECK (length(sender) <= 500),
  sender_email text CHECK (length(sender_email) <= 320),
  recipients  text CHECK (length(recipients) <= 4000),
  received_at timestamptz NOT NULL DEFAULT now(),
  body_text   text CHECK (length(body_text) <= 200000),
  status      text NOT NULL DEFAULT 'a_traiter' CHECK (status IN ('a_traiter','rattache','ignore')),
  suggestion  jsonb NOT NULL DEFAULT '{}'::jsonb,
  project_id  uuid,
  organization_id uuid,
  contact_id  uuid,
  equipment_id uuid,
  activity_id uuid,
  processed_by uuid REFERENCES users(id),
  processed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  search      tsvector GENERATED ALWAYS AS (to_tsvector('simple', app.norm(subject) || ' ' || app.norm(sender) || ' ' || app.norm(left(body_text, 20000)))) STORED,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, owner_id, content_hash),
  CHECK (status <> 'rattache' OR project_id IS NOT NULL),
  FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id) ON DELETE SET NULL (connection_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id),
  FOREIGN KEY (tenant_id, organization_id) REFERENCES organizations(tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts(tenant_id, id),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment(tenant_id, id),
  FOREIGN KEY (tenant_id, activity_id) REFERENCES activities(tenant_id, id) ON DELETE SET NULL (activity_id)
);
CREATE UNIQUE INDEX inbox_items_external_uq ON inbox_items (connection_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX inbox_items_owner_idx ON inbox_items (tenant_id, owner_id, status, received_at DESC);
CREATE INDEX inbox_items_project_idx ON inbox_items (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX inbox_items_search_idx ON inbox_items USING gin(search);

CREATE TABLE inbox_attachments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inbox_item_id uuid NOT NULL,
  document_id uuid NOT NULL,
  filename    text NOT NULL CHECK (length(filename) BETWEEN 1 AND 300),
  is_original boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inbox_item_id, document_id),
  FOREIGN KEY (tenant_id, inbox_item_id) REFERENCES inbox_items(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);

-- Rattachement : le projet doit être modifiable par l'utilisateur ; trace du traitement.
CREATE OR REPLACE FUNCTION app.inbox_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'rattache' AND (TG_OP = 'INSERT' OR OLD.status <> 'rattache' OR OLD.project_id IS DISTINCT FROM NEW.project_id) THEN
    IF NOT app.project_write_ok(NEW.tenant_id, NEW.project_id) THEN
      RAISE EXCEPTION 'Rattachement interdit à ce projet' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.processed_by := app.current_user_id();
    NEW.processed_at := now();
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.content_hash <> OLD.content_hash OR NEW.external_id IS DISTINCT FROM OLD.external_id
      OR NEW.owner_id <> OLD.owner_id OR NEW.source <> OLD.source) THEN
    RAISE EXCEPTION 'Provenance non modifiable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_inbox_guard BEFORE INSERT OR UPDATE ON inbox_items FOR EACH ROW EXECUTE FUNCTION app.inbox_guard();

-- ---------------------------------------------------------------------------
-- Liens externes d'un projet (Drive, Asana, Agenda…) : référence, pas de copie
-- ---------------------------------------------------------------------------
CREATE TABLE external_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  provider    text NOT NULL CHECK (provider IN ('drive','asana','calendar','autre')),
  url         text NOT NULL CHECK (url ~ '^https://' AND length(url) <= 2000),
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  notes       text CHECK (length(notes) <= 2000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (project_id, url),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Brouillons d'email : envoi uniquement après validation explicite
-- ---------------------------------------------------------------------------
CREATE TABLE email_drafts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_id    uuid NOT NULL REFERENCES users(id) DEFAULT app.current_user_id(),
  project_id  uuid,
  inbox_item_id uuid,
  to_addrs    text[] NOT NULL CHECK (cardinality(to_addrs) BETWEEN 1 AND 50),
  cc_addrs    text[] NOT NULL DEFAULT '{}' CHECK (cardinality(cc_addrs) <= 50),
  subject     text NOT NULL CHECK (length(subject) BETWEEN 1 AND 500),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 50000),
  in_reply_to text CHECK (length(in_reply_to) <= 1000),
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','envoi','envoye','echec')),
  message_id  text,
  error       text CHECK (length(error) <= 2000),
  approved_at timestamptz,
  sent_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id),
  FOREIGN KEY (tenant_id, inbox_item_id) REFERENCES inbox_items(tenant_id, id) ON DELETE SET NULL (inbox_item_id)
);

CREATE OR REPLACE FUNCTION app.draft_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('envoi','envoye') THEN RAISE EXCEPTION 'Email envoyé : non modifiable' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'envoye' THEN RAISE EXCEPTION 'Email envoyé : non modifiable' USING ERRCODE = 'check_violation'; END IF;
  IF OLD.status = 'envoi' AND NEW.status NOT IN ('envoye','echec') THEN
    RAISE EXCEPTION 'Envoi en cours' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('envoi','envoye') AND (NEW.to_addrs IS DISTINCT FROM OLD.to_addrs OR NEW.cc_addrs IS DISTINCT FROM OLD.cc_addrs
      OR NEW.subject IS DISTINCT FROM OLD.subject OR NEW.body IS DISTINCT FROM OLD.body) THEN
    RAISE EXCEPTION 'Contenu figé pendant l''envoi' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'envoi' AND OLD.status <> 'envoi' THEN NEW.approved_at := now(); END IF;
  IF NEW.status = 'envoye' THEN NEW.sent_at := coalesce(NEW.sent_at, now()); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_draft_guard BEFORE UPDATE OR DELETE ON email_drafts FOR EACH ROW EXECUTE FUNCTION app.draft_guard();

-- ---------------------------------------------------------------------------
-- Triggers standards (audit sans contenu des messages) et RLS
-- ---------------------------------------------------------------------------
SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY['connections','external_links']) AS t;
CREATE TRIGGER trg_created_by BEFORE INSERT ON inbox_items FOR EACH ROW EXECUTE FUNCTION app.set_created_by();
CREATE TRIGGER trg_touch BEFORE UPDATE ON inbox_items FOR EACH ROW EXECUTE FUNCTION app.touch_row();
CREATE TRIGGER trg_audit AFTER UPDATE OF status, project_id ON inbox_items FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER trg_created_by BEFORE INSERT ON email_drafts FOR EACH ROW EXECUTE FUNCTION app.set_created_by();
CREATE TRIGGER trg_touch BEFORE UPDATE ON email_drafts FOR EACH ROW EXECUTE FUNCTION app.touch_row();
CREATE TRIGGER trg_audit AFTER UPDATE OF status ON email_drafts FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE connection_secrets ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('connections',  'app.tenant_ok(tenant_id) AND user_id = app.current_user_id()', 'app.tenant_ok(tenant_id) AND user_id = app.current_user_id()', true),
    ('sync_jobs',    'app.tenant_ok(tenant_id) AND app.connection_owned(connection_id)', 'app.tenant_ok(tenant_id) AND app.connection_owned(connection_id)', false),
    ('inbox_items',  'app.tenant_ok(tenant_id) AND (owner_id = app.current_user_id() OR (status = ''rattache'' AND app.project_ok(tenant_id, project_id)))',
                     'app.tenant_ok(tenant_id) AND owner_id = app.current_user_id()', true),
    ('inbox_attachments', 'app.tenant_ok(tenant_id) AND EXISTS (SELECT 1 FROM inbox_items i WHERE i.id = inbox_item_id)',
                     'app.tenant_ok(tenant_id) AND EXISTS (SELECT 1 FROM inbox_items i WHERE i.id = inbox_item_id AND i.owner_id = app.current_user_id())', true),
    ('external_links', 'app.project_ok(tenant_id, project_id)', 'app.project_write_ok(tenant_id, project_id)', true),
    ('email_drafts', 'app.tenant_ok(tenant_id) AND owner_id = app.current_user_id()', 'app.tenant_ok(tenant_id) AND owner_id = app.current_user_id()', true)
  ) AS v(tbl, rd, wr, del) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE%s ON %I TO app_authenticated', CASE WHEN r.del THEN ', DELETE' ELSE '' END, r.tbl);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_authenticated USING (%s)', r.tbl || '_select', r.tbl, r.rd);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO app_authenticated WITH CHECK (%s)', r.tbl || '_insert', r.tbl, r.wr);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE TO app_authenticated USING (%s) WITH CHECK (%s)', r.tbl || '_update', r.tbl, r.wr, r.wr);
    IF r.del THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR DELETE TO app_authenticated USING (%s)', r.tbl || '_delete', r.tbl, r.wr);
    END IF;
  END LOOP;
END $$;

-- Documents : aussi lisibles via une pièce de l'Inbox visible (propriétaire, ou projet après rattachement)
DROP POLICY documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT TO app_authenticated USING (
  app.tenant_ok(tenant_id) AND (
    app.biz_read() OR created_by = app.current_user_id()
    OR EXISTS (SELECT 1 FROM intervention_reports r WHERE r.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM intervention_photos p WHERE p.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM equipment_documents d WHERE d.document_id = documents.id)
    OR EXISTS (SELECT 1 FROM inbox_attachments a WHERE a.document_id = documents.id)
  )
);
