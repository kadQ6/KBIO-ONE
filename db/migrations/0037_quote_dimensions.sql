-- 2026-12-11 — Comparateur à 4 dimensions (technique, commerciale, logistique, cycle de vie).
ALTER TABLE supplier_quotes
  ADD COLUMN conformity text CHECK (conformity IN ('conforme','partiel','non_conforme')),
  ADD COLUMN performance_notes text CHECK (length(performance_notes) <= 5000),
  ADD COLUMN customs_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (customs_amount >= 0),
  ADD COLUMN customs_included boolean NOT NULL DEFAULT false,
  ADD COLUMN consumables_annual numeric(18,2) CHECK (consumables_annual >= 0),
  ADD COLUMN maintenance_annual numeric(18,2) CHECK (maintenance_annual >= 0);
ALTER TABLE quote_lines
  ADD COLUMN brand text CHECK (length(brand) <= 200),
  ADD COLUMN model text CHECK (length(model) <= 200);
