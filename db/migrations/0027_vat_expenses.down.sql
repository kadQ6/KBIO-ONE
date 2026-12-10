DROP VIEW IF EXISTS vat_items;
DELETE FROM vat_recoveries WHERE expense_id IS NOT NULL;
DROP POLICY vat_recoveries_select ON vat_recoveries;
DROP POLICY vat_recoveries_insert ON vat_recoveries;
DROP POLICY vat_recoveries_update ON vat_recoveries;
DROP POLICY vat_recoveries_delete ON vat_recoveries;
CREATE POLICY vat_recoveries_select ON vat_recoveries FOR SELECT TO app_authenticated USING (app.fin_read(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY vat_recoveries_insert ON vat_recoveries FOR INSERT TO app_authenticated WITH CHECK (app.fin_write(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY vat_recoveries_update ON vat_recoveries FOR UPDATE TO app_authenticated
  USING (app.fin_write(tenant_id, app.invoice_project(invoice_id))) WITH CHECK (app.fin_write(tenant_id, app.invoice_project(invoice_id)));
CREATE POLICY vat_recoveries_delete ON vat_recoveries FOR DELETE TO app_authenticated USING (app.fin_write(tenant_id, app.invoice_project(invoice_id)));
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
DROP FUNCTION IF EXISTS app.vat_recovery_project(uuid, uuid);
DROP FUNCTION IF EXISTS app.expense_project(uuid);
ALTER TABLE vat_recoveries DROP CONSTRAINT vat_recoveries_one_source;
ALTER TABLE vat_recoveries DROP COLUMN expense_id;
ALTER TABLE vat_recoveries ALTER COLUMN invoice_id SET NOT NULL;
