-- Business : matrice de conformité d'appel d'offres (administratif / technique) et coût rendu destination.
CREATE TABLE tender_compliance (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL,
  category    text NOT NULL CHECK (category IN ('administratif','technique')),
  line_no     integer NOT NULL CHECK (line_no > 0),
  reference   text CHECK (length(reference) <= 200),
  requirement text NOT NULL CHECK (length(requirement) BETWEEN 1 AND 2000),
  response    text CHECK (length(response) <= 5000),
  status      text NOT NULL DEFAULT 'a_verifier' CHECK (status IN ('a_verifier','conforme','partiel','non_conforme','sans_objet')),
  eliminatory boolean NOT NULL DEFAULT false,
  evidence    text CHECK (length(evidence) <= 500),
  owner_id    uuid REFERENCES users(id),
  due_date    date,
  requirement_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (opportunity_id, category, line_no),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, requirement_id) REFERENCES requirements(tenant_id, id) ON DELETE SET NULL (requirement_id)
);
CREATE UNIQUE INDEX tender_compliance_req_uq ON tender_compliance (requirement_id) WHERE requirement_id IS NOT NULL;
CREATE INDEX tender_compliance_owner_idx ON tender_compliance (owner_id) WHERE owner_id IS NOT NULL;
SELECT app.install_standard_triggers('tender_compliance');
ALTER TABLE tender_compliance ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON tender_compliance TO app_authenticated;
CREATE POLICY tender_compliance_select ON tender_compliance FOR SELECT TO app_authenticated USING (app.opp_ok(tenant_id, opportunity_id));
CREATE POLICY tender_compliance_insert ON tender_compliance FOR INSERT TO app_authenticated WITH CHECK (app.opp_ok(tenant_id, opportunity_id) AND app.biz_write());
CREATE POLICY tender_compliance_update ON tender_compliance FOR UPDATE TO app_authenticated
  USING (app.opp_ok(tenant_id, opportunity_id) AND app.biz_write()) WITH CHECK (app.opp_ok(tenant_id, opportunity_id));
CREATE POLICY tender_compliance_delete ON tender_compliance FOR DELETE TO app_authenticated USING (app.opp_ok(tenant_id, opportunity_id) AND app.biz_write());

-- Coût rendu destination : assurance et frais à destination (transit, manutention, acheminement sur site), devise du devis.
ALTER TABLE supplier_quotes
  ADD COLUMN insurance_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (insurance_amount >= 0),
  ADD COLUMN destination_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (destination_amount >= 0);

-- Conditions commerciales destinées au client (imprimées sur l'offre) ; « notes » reste interne.
ALTER TABLE proposal_versions ADD COLUMN client_terms text CHECK (length(client_terms) <= 5000);
