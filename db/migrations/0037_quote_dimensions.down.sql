ALTER TABLE quote_lines DROP COLUMN model, DROP COLUMN brand;
ALTER TABLE supplier_quotes DROP COLUMN maintenance_annual, DROP COLUMN consumables_annual, DROP COLUMN customs_included,
  DROP COLUMN customs_amount, DROP COLUMN performance_notes, DROP COLUMN conformity;
