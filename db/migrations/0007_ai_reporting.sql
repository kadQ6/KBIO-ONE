-- K'BIO ONE — Migration 0007 : assistant IA (garde-fous, journal des appels), rapports projet sourcés

-- Risque créé depuis une entrée de journal (comme les actions)
ALTER TABLE risks ADD COLUMN source_activity_id uuid;
ALTER TABLE risks ADD CONSTRAINT risks_source_activity_fk
  FOREIGN KEY (tenant_id, source_activity_id) REFERENCES activities(tenant_id, id) ON DELETE SET NULL (source_activity_id);

-- ---------------------------------------------------------------------------
-- Paramètres IA par espace : désactivé par défaut, autorisation explicite d'un administrateur
-- ---------------------------------------------------------------------------
CREATE TABLE ai_settings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  enabled     boolean NOT NULL DEFAULT false,
  data_consent boolean NOT NULL DEFAULT false,
  consent_by  uuid REFERENCES users(id),
  consent_at  timestamptz,
  monthly_token_limit integer NOT NULL DEFAULT 2000000 CHECK (monthly_token_limit BETWEEN 0 AND 100000000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  CHECK (NOT enabled OR data_consent)
);

CREATE OR REPLACE FUNCTION app.ai_settings_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.data_consent AND (TG_OP = 'INSERT' OR NOT OLD.data_consent) THEN
    NEW.consent_by := app.current_user_id(); NEW.consent_at := now();
  ELSIF NOT NEW.data_consent THEN
    IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.data_consent) THEN
      RAISE EXCEPTION 'Autorisation d''envoi de données requise avant activation' USING ERRCODE = 'check_violation';
    END IF;
    NEW.consent_by := NULL; NEW.consent_at := NULL; NEW.enabled := false;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ai_settings_guard BEFORE INSERT OR UPDATE ON ai_settings FOR EACH ROW EXECUTE FUNCTION app.ai_settings_guard();

-- ---------------------------------------------------------------------------
-- Journal des appels IA (ajout seul) : finalité, modèle, jetons, coût estimé, sources consultées
-- ---------------------------------------------------------------------------
CREATE TABLE ai_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) DEFAULT app.current_user_id(),
  purpose     text NOT NULL CHECK (purpose IN ('assistant','briefing','report_summary','extraction')),
  project_id  uuid,
  model       text NOT NULL CHECK (length(model) <= 100),
  status      text NOT NULL CHECK (status IN ('ok','erreur','refus','bloque')),
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens integer NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens integer NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_usd    numeric(12,6) NOT NULL DEFAULT 0,
  duration_ms integer,
  tool_calls  integer NOT NULL DEFAULT 0,
  sources     jsonb NOT NULL DEFAULT '[]'::jsonb,
  error       text CHECK (length(error) <= 2000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE SET NULL (project_id)
);
CREATE INDEX ai_runs_tenant_idx ON ai_runs (tenant_id, created_at DESC);
CREATE TRIGGER ai_runs_immutable BEFORE UPDATE OR DELETE ON ai_runs FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- Consommation du mois (tous utilisateurs de l'espace) pour le plafond, sans exposer les appels des autres
CREATE OR REPLACE FUNCTION app.ai_month_tokens(t uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT CASE WHEN app.tenant_ok(t) THEN coalesce(sum(input_tokens + output_tokens + cache_write_tokens), 0) ELSE 0 END
  FROM ai_runs WHERE tenant_id = t AND created_at >= date_trunc('month', now())
$$;
GRANT EXECUTE ON FUNCTION app.ai_month_tokens(uuid) TO app_authenticated;

-- ---------------------------------------------------------------------------
-- Rapports projet : faits calculés et sourcés (instantané), synthèse IA facultative, validation = figé
-- ---------------------------------------------------------------------------
CREATE TABLE project_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL,
  period_start date NOT NULL,
  period_end  date NOT NULL,
  content     jsonb NOT NULL,
  ai_summary  text CHECK (length(ai_summary) <= 20000),
  ai_run_id   uuid REFERENCES ai_runs(id),
  status      text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','valide')),
  validated_by uuid REFERENCES users(id),
  validated_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  CHECK (period_end >= period_start),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_reports_project_idx ON project_reports (tenant_id, project_id, created_at DESC);

CREATE OR REPLACE FUNCTION app.report_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'valide' THEN RAISE EXCEPTION 'Rapport validé : non modifiable' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'valide' THEN RAISE EXCEPTION 'Rapport validé : non modifiable' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.content IS DISTINCT FROM OLD.content OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.period_start IS DISTINCT FROM OLD.period_start OR NEW.period_end IS DISTINCT FROM OLD.period_end THEN
    RAISE EXCEPTION 'Faits du rapport immuables : générer un nouveau rapport' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'valide' THEN NEW.validated_by := app.current_user_id(); NEW.validated_at := now(); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_report_guard BEFORE UPDATE OR DELETE ON project_reports FOR EACH ROW EXECUTE FUNCTION app.report_guard();

-- Extraction documentaire (proposition non validée) sur un élément de l'Inbox
ALTER TABLE inbox_items ADD COLUMN ai_extraction jsonb, ADD COLUMN ai_run_id uuid REFERENCES ai_runs(id);

SELECT app.install_standard_triggers(t::regclass) FROM unnest(ARRAY['ai_settings','project_reports']) AS t;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('ai_settings', 'app.tenant_ok(tenant_id)', 'app.tenant_ok(tenant_id) AND app.has_role(''admin'')', false),
    ('project_reports', 'app.project_ok(tenant_id, project_id)', 'app.project_write_ok(tenant_id, project_id)', true)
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

ALTER TABLE ai_runs ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON ai_runs TO app_authenticated;
CREATE POLICY ai_runs_select ON ai_runs FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND (user_id = app.current_user_id() OR app.has_role('admin')));
CREATE POLICY ai_runs_insert ON ai_runs FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND user_id = app.current_user_id());
