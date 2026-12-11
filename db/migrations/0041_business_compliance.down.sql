ALTER TABLE proposal_versions DROP COLUMN IF EXISTS client_terms;
ALTER TABLE supplier_quotes DROP COLUMN IF EXISTS destination_amount, DROP COLUMN IF EXISTS insurance_amount;
DROP TABLE IF EXISTS tender_compliance;
