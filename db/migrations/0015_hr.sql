-- RH projets : personnes (salariés des entités ou intervenants externes refacturés), coût employeur mensuel
-- (confidentiel : admin / direction / finance), affectation en % par mois et par projet, notes de frais rattachées.
-- Le chef de projet voit le coût RH agrégé de ses projets (fonction app.project_hr_costs), jamais les salaires individuels.

CREATE OR REPLACE FUNCTION app.hr_admin() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app.has_role('admin', 'direction', 'finance') $$;
CREATE OR REPLACE FUNCTION app.hr_read() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app.has_role('admin', 'direction', 'finance', 'chef_projet') $$;

CREATE TABLE hr_people (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  full_name     text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 200),
  job_title     text CHECK (length(job_title) <= 200),
  employer_entity_id uuid,
  employer_org_id    uuid,
  contract_type text NOT NULL DEFAULT 'cdi' CHECK (contract_type IN ('cdi','cdd','mission','freelance','sous_traitance','stage','autre')),
  start_on      date,
  end_on        date,
  user_id       uuid REFERENCES users(id),
  -- Décoché quand le coût est déjà porté par des factures fournisseur du projet (sous-traitant qui refacture) : pas de double comptage
  count_in_finance boolean NOT NULL DEFAULT true,
  email         text CHECK (length(email) <= 320),
  phone         text CHECK (length(phone) <= 50),
  notes         text CHECK (length(notes) <= 5000),
  archived_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid REFERENCES users(id),
  version       integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  CONSTRAINT hr_people_employer CHECK ((employer_entity_id IS NULL) <> (employer_org_id IS NULL)),
  CONSTRAINT hr_people_dates CHECK (end_on IS NULL OR start_on IS NULL OR end_on >= start_on),
  FOREIGN KEY (tenant_id, employer_entity_id) REFERENCES legal_entities(tenant_id, id),
  FOREIGN KEY (tenant_id, employer_org_id) REFERENCES organizations(tenant_id, id)
);

-- Coût employeur mensuel en vigueur à partir d'un mois (le dernier taux ≤ mois s'applique)
CREATE TABLE hr_cost_rates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  person_id       uuid NOT NULL,
  effective_from  date NOT NULL CHECK (extract(day FROM effective_from) = 1),
  currency        char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_salary    numeric(18,2) NOT NULL DEFAULT 0 CHECK (gross_salary >= 0),
  employer_charges numeric(18,2) NOT NULL DEFAULT 0 CHECK (employer_charges >= 0),
  other_costs     numeric(18,2) NOT NULL DEFAULT 0 CHECK (other_costs >= 0),
  note            text CHECK (length(note) <= 1000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (person_id, effective_from),
  FOREIGN KEY (tenant_id, person_id) REFERENCES hr_people(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE hr_allocations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  person_id   uuid NOT NULL,
  project_id  uuid NOT NULL,
  month       date NOT NULL CHECK (extract(day FROM month) = 1),
  percent     numeric(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  note        text CHECK (length(note) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (person_id, project_id, month),
  FOREIGN KEY (tenant_id, person_id) REFERENCES hr_people(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX hr_allocations_project_idx ON hr_allocations(project_id, month);

-- Total ≤ 100 % par personne et par mois (tous projets, y compris ceux hors périmètre de l'auteur) ; mois dans la période d'emploi
CREATE OR REPLACE FUNCTION app.hr_allocation_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE total numeric; p record;
BEGIN
  SELECT start_on, end_on, archived_at INTO p FROM hr_people WHERE id = NEW.person_id;
  IF p.start_on IS NOT NULL AND NEW.month < date_trunc('month', p.start_on)::date
     OR p.end_on IS NOT NULL AND NEW.month > p.end_on THEN
    RAISE EXCEPTION 'Affectation hors de la période d''emploi' USING ERRCODE = 'check_violation', CONSTRAINT = 'hr_allocation_period';
  END IF;
  SELECT coalesce(sum(percent), 0) + NEW.percent INTO total FROM hr_allocations
    WHERE person_id = NEW.person_id AND month = NEW.month AND id <> NEW.id;
  IF total > 100 THEN
    RAISE EXCEPTION 'Affectation totale supérieure à 100 %% (% %%)', total USING ERRCODE = 'check_violation', CONSTRAINT = 'hr_allocation_total';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_hr_allocation_guard BEFORE INSERT OR UPDATE ON hr_allocations FOR EACH ROW EXECUTE FUNCTION app.hr_allocation_guard();

-- Notes de frais : rattachement à la personne RH (en plus de l'éventuel compte utilisateur)
ALTER TABLE expenses ADD COLUMN person_id uuid;
ALTER TABLE expenses ADD FOREIGN KEY (tenant_id, person_id) REFERENCES hr_people(tenant_id, id);
CREATE INDEX expenses_person_idx ON expenses(person_id) WHERE person_id IS NOT NULL;

SELECT app.install_standard_triggers('hr_people'::regclass);
SELECT app.install_standard_triggers('hr_cost_rates'::regclass);
SELECT app.install_standard_triggers('hr_allocations'::regclass);

ALTER TABLE hr_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_cost_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_allocations ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON hr_people, hr_cost_rates, hr_allocations TO app_authenticated;

-- Fiche personne (sans salaire) : lisible par les rôles RH et les chefs de projet ; modifiable par admin / direction / finance
CREATE POLICY hr_people_select ON hr_people FOR SELECT TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.hr_read() AND app.entity_ok(tenant_id, employer_entity_id));
CREATE POLICY hr_people_insert ON hr_people FOR INSERT TO app_authenticated
  WITH CHECK (app.tenant_ok(tenant_id) AND app.hr_admin() AND app.entity_ok(tenant_id, employer_entity_id));
CREATE POLICY hr_people_update ON hr_people FOR UPDATE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.hr_admin() AND app.entity_ok(tenant_id, employer_entity_id))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.hr_admin() AND app.entity_ok(tenant_id, employer_entity_id));
CREATE POLICY hr_people_delete ON hr_people FOR DELETE TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.hr_admin() AND app.entity_ok(tenant_id, employer_entity_id));

-- Coûts individuels : admin / direction / finance uniquement
CREATE POLICY hr_cost_rates_all ON hr_cost_rates FOR ALL TO app_authenticated
  USING (app.tenant_ok(tenant_id) AND app.hr_admin() AND EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id))
  WITH CHECK (app.tenant_ok(tenant_id) AND app.hr_admin() AND EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id));

-- Affectations : rôles RH (projets visibles) ; chef de projet sur les projets qu'il gère (lecture : projets de son périmètre)
CREATE POLICY hr_allocations_select ON hr_allocations FOR SELECT TO app_authenticated
  USING (app.project_ok(tenant_id, project_id) AND (app.hr_admin() OR app.has_role('chef_projet')));
CREATE POLICY hr_allocations_insert ON hr_allocations FOR INSERT TO app_authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM hr_people p WHERE p.id = person_id) AND (
    (app.hr_admin() AND app.project_ok(tenant_id, project_id)) OR (app.has_role('chef_projet') AND app.project_manage_ok(tenant_id, project_id))));
CREATE POLICY hr_allocations_update ON hr_allocations FOR UPDATE TO app_authenticated
  USING ((app.hr_admin() AND app.project_ok(tenant_id, project_id)) OR (app.has_role('chef_projet') AND app.project_manage_ok(tenant_id, project_id)))
  WITH CHECK ((app.hr_admin() AND app.project_ok(tenant_id, project_id)) OR (app.has_role('chef_projet') AND app.project_manage_ok(tenant_id, project_id)));
CREATE POLICY hr_allocations_delete ON hr_allocations FOR DELETE TO app_authenticated
  USING ((app.hr_admin() AND app.project_ok(tenant_id, project_id)) OR (app.has_role('chef_projet') AND app.project_manage_ok(tenant_id, project_id)));

-- Coût RH agrégé par projet, mois et devise (affectation × coût mensuel en vigueur), sans détail individuel.
-- unpriced = nombre d'affectations sans coût mensuel connu (montant manquant signalé, jamais inventé).
CREATE OR REPLACE FUNCTION app.project_hr_costs(p_projects uuid[])
RETURNS TABLE (project_id uuid, month date, currency char(3), counted boolean, amount numeric, unpriced integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, app AS $$
  SELECT a.project_id, a.month, r.currency, p.count_in_finance,
    coalesce(sum((r.gross_salary + r.employer_charges + r.other_costs) * a.percent / 100), 0)::numeric(18,2),
    count(*) FILTER (WHERE r.currency IS NULL)::int
  FROM hr_allocations a
  JOIN projects pr ON pr.id = a.project_id
  JOIN hr_people p ON p.id = a.person_id
  LEFT JOIN LATERAL (SELECT * FROM hr_cost_rates c WHERE c.person_id = a.person_id AND c.effective_from <= a.month
    ORDER BY c.effective_from DESC LIMIT 1) r ON true
  WHERE a.project_id = ANY(p_projects) AND app.hr_read() AND app.project_ok(pr.tenant_id, a.project_id)
  GROUP BY a.project_id, a.month, r.currency, p.count_in_finance
$$;
REVOKE ALL ON FUNCTION app.project_hr_costs(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_hr_costs(uuid[]) TO app_authenticated;
