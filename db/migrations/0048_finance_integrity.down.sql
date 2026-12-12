DROP TRIGGER IF EXISTS trg_project_currency_guard ON projects;
DROP FUNCTION IF EXISTS app.project_currency_guard();
DROP TRIGGER IF EXISTS trg_credit_note_guard ON invoices;
DROP FUNCTION IF EXISTS app.credit_note_guard();
DROP VIEW vat_items;
CREATE VIEW vat_items WITH (security_invoker = true) AS
  SELECT 'facture'::text AS source, i.id, i.tenant_id, i.project_id, i.number AS ref, o.name AS party, i.issue_date AS doc_date, i.currency, i.tax_amount,
         coalesce(v.status, 'a_recuperer') AS status, v.declared_period, v.recovered_on, v.notes
  FROM invoices i JOIN organizations o ON o.id = i.org_id LEFT JOIN vat_recoveries v ON v.invoice_id = i.id
  WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status = 'validee' AND i.tax_amount > 0
  UNION ALL
  SELECT 'note'::text, e.id, e.tenant_id, e.project_id, e.label, coalesce(hp.full_name, u.full_name), e.spent_on, e.currency, e.tax_amount,
         coalesce(v.status, 'a_recuperer'), v.declared_period, v.recovered_on, v.notes
  FROM expenses e LEFT JOIN hr_people hp ON hp.id = e.person_id LEFT JOIN users u ON u.id = e.employee_id
  LEFT JOIN vat_recoveries v ON v.expense_id = e.id
  WHERE e.status IN ('approuvee','remboursee') AND e.tax_amount > 0;
GRANT SELECT ON vat_items TO app_authenticated;
CREATE OR REPLACE FUNCTION app.vat_recovery_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app AS $$
DECLARE i invoices%ROWTYPE; x expenses%ROWTYPE; doc_date date;
BEGIN
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.invoice_id IS NOT NULL THEN
    SELECT * INTO i FROM invoices WHERE id = NEW.invoice_id;
    IF i.direction <> 'fournisseur' OR i.kind <> 'facture' OR i.status <> 'validee' OR i.tax_amount <= 0 THEN
      RAISE EXCEPTION 'TVA récupérable : facture fournisseur validée avec TVA requise' USING ERRCODE = 'check_violation';
    END IF;
    doc_date := i.issue_date;
  ELSE
    SELECT * INTO x FROM expenses WHERE id = NEW.expense_id;
    IF x.status NOT IN ('approuvee','remboursee') OR x.tax_amount <= 0 THEN
      RAISE EXCEPTION 'TVA récupérable : note de frais approuvée avec TVA requise' USING ERRCODE = 'check_violation';
    END IF;
    doc_date := x.spent_on;
  END IF;
  IF NEW.recovered_on IS NOT NULL AND NEW.recovered_on < doc_date THEN
    RAISE EXCEPTION 'TVA récupérable : date de récupération antérieure à la facture' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('a_recuperer','non_recuperable') THEN NEW.recovered_on := NULL; END IF;
  IF NEW.status = 'a_recuperer' THEN NEW.declared_period := NULL; END IF;
  RETURN NEW;
END $$;
