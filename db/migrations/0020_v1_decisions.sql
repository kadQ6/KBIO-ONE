-- Décisions V1 du 2026-12-06 (spécification du modèle de données et des droits par rôle)
-- 1. Toute commande est approuvée par la direction (seuil 0) ; l'envoi reste ouvert à la finance.
-- 2. Suivi de la TVA récupérable des factures fournisseur (en retard 1 mois après la date de facture : calcul applicatif).
-- 3. Probabilité par défaut selon l'étape du pipeline.

-- ---------------------------------------------------------------------------
-- 1. Approbation des commandes : direction (et admin) uniquement
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.po_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'demande' THEN RAISE EXCEPTION 'Seule une demande peut être supprimée' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'demande' THEN RAISE EXCEPTION 'Une commande commence au statut demande' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (OLD.status, NEW.status) IN (('demande','approuvee'), ('demande','annulee'), ('approuvee','envoyee'), ('approuvee','annulee'),
        ('envoyee','annulee'), ('envoyee','recue_partielle'), ('envoyee','recue'), ('recue_partielle','recue'), ('approuvee','demande'),
        ('recue','recue_partielle'), ('recue_partielle','envoyee')) THEN
      RAISE EXCEPTION 'Transition de commande interdite : % → %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status = 'demande' AND NEW.status = 'approuvee' AND NOT app.has_role('admin','direction') THEN
      RAISE EXCEPTION 'Approbation réservée à la direction' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status = 'approuvee' AND NEW.status = 'envoyee' AND NOT app.has_role('admin','direction','finance') THEN
      RAISE EXCEPTION 'Approbation réservée à la direction' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'approuvee' THEN NEW.approved_by := app.current_user_id(); NEW.approved_at := now(); END IF;
    IF NEW.status = 'annulee' AND EXISTS (SELECT 1 FROM po_lines WHERE po_id = NEW.id AND received_qty > 0) THEN
      RAISE EXCEPTION 'Commande déjà réceptionnée : annulation impossible' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status NOT IN ('demande') AND (NEW.currency, NEW.fx_rate, NEW.supplier_org_id, NEW.project_id) IS DISTINCT FROM (OLD.currency, OLD.fx_rate, OLD.supplier_org_id, OLD.project_id) THEN
    RAISE EXCEPTION 'Commande approuvée : fournisseur, devise et taux figés' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 2. TVA récupérable (une ligne par facture fournisseur suivie ; absence de ligne = « à récupérer »)
-- ---------------------------------------------------------------------------
CREATE TABLE vat_recoveries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id  uuid NOT NULL,
  status      text NOT NULL DEFAULT 'a_recuperer' CHECK (status IN ('a_recuperer','declaree','recuperee','non_recuperable')),
  declared_period char(7) CHECK (declared_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  recovered_on date,
  notes       text CHECK (length(notes) <= 2000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (invoice_id),
  CHECK (status <> 'declaree' OR declared_period IS NOT NULL),
  CHECK (status <> 'recuperee' OR recovered_on IS NOT NULL),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id) ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION app.vat_recovery_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE i invoices%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT * INTO i FROM invoices WHERE id = NEW.invoice_id;
  IF i.direction <> 'fournisseur' OR i.kind <> 'facture' OR i.status <> 'validee' OR i.tax_amount <= 0 THEN
    RAISE EXCEPTION 'TVA récupérable : facture fournisseur validée avec TVA requise' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.recovered_on IS NOT NULL AND NEW.recovered_on < i.issue_date THEN
    RAISE EXCEPTION 'TVA récupérable : date de récupération antérieure à la facture' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('a_recuperer','non_recuperable') THEN NEW.recovered_on := NULL; END IF;
  IF NEW.status = 'a_recuperer' THEN NEW.declared_period := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_vat_recovery_guard BEFORE INSERT OR UPDATE ON vat_recoveries FOR EACH ROW EXECUTE FUNCTION app.vat_recovery_guard();
SELECT app.install_standard_triggers('vat_recoveries');

ALTER TABLE vat_recoveries ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON vat_recoveries TO app_authenticated;
CREATE POLICY vat_recoveries_select ON vat_recoveries FOR SELECT TO app_authenticated USING (app.fin_read(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY vat_recoveries_insert ON vat_recoveries FOR INSERT TO app_authenticated WITH CHECK (app.fin_write(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY vat_recoveries_update ON vat_recoveries FOR UPDATE TO app_authenticated
  USING (app.fin_write(tenant_id, app.invoice_project(invoice_id))) WITH CHECK (app.fin_write(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY vat_recoveries_delete ON vat_recoveries FOR DELETE TO app_authenticated USING (app.fin_write(tenant_id, app.invoice_project(invoice_id)));

-- ---------------------------------------------------------------------------
-- 3. Probabilité par défaut selon l'étape
--    Une probabilité saisie à la main (différente du défaut de l'étape précédente) est conservée.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.stage_default_probability(s app.opportunity_stage) RETURNS smallint
LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE s
    WHEN 'detecte' THEN 10 WHEN 'qualifie' THEN 25 WHEN 'go_nogo' THEN 25
    WHEN 'consultation' THEN 40 WHEN 'chiffrage' THEN 40 WHEN 'offre_envoyee' THEN 50
    WHEN 'negociation' THEN 75 WHEN 'gagne' THEN 100 ELSE 0 END)::smallint
$$;

CREATE OR REPLACE FUNCTION app.opportunity_default_probability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.probability IS NULL THEN NEW.probability := app.stage_default_probability(NEW.stage); END IF;
  ELSIF NEW.stage IS DISTINCT FROM OLD.stage
        AND NEW.probability IS NOT DISTINCT FROM OLD.probability
        AND (OLD.probability IS NULL OR OLD.probability = app.stage_default_probability(OLD.stage) OR NEW.stage IN ('gagne','perdu','abandonne')) THEN
    NEW.probability := app.stage_default_probability(NEW.stage);
  END IF;
  RETURN NEW;
END $$;
-- Nom choisi pour s'exécuter avant trg_opp_stage_upd (ordre alphabétique des triggers BEFORE)
CREATE TRIGGER trg_opp_proba BEFORE INSERT OR UPDATE ON opportunities FOR EACH ROW EXECUTE FUNCTION app.opportunity_default_probability();

-- Reprise : opportunités ouvertes sans probabilité
UPDATE opportunities SET probability = app.stage_default_probability(stage)
WHERE probability IS NULL AND project_id IS NULL
  AND stage IN ('detecte','qualifie','go_nogo','consultation','chiffrage','offre_envoyee','negociation');
